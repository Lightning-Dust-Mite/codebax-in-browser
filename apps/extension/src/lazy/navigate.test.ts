import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { lintChunk } from "../gates/manifest-lint.ts";
import type { GestureEvent } from "./gesture";
import {
  type CommitDeps,
  commit,
  type MintDeps,
  type MintInput,
  mint,
  type RouteView,
  type SameFile,
  type VerifiedNav,
} from "./navigate";
import type { PageHint } from "./pageHint";

// Plain objects stand in for events: the guard reads only the GestureEvent fields, and `isTrusted` is read-only on a real event.
const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const click = (over: Partial<GestureEvent> = {}): GestureEvent => ({
  isTrusted: true,
  button: 0,
  metaKey: false,
  ctrlKey: true,
  altKey: false,
  shiftKey: false,
  defaultPrevented: false,
  ...over,
});

type World = { hint: PageHint | null; route: RouteView | null; active: boolean | undefined; calls: string[] };
const world = (): World => ({
  hint: { sha: SHA, path: "src/a.py" },
  route: { owner: "octo", repo: "hello", key: `${SHA}/src/a.py`, sha: SHA },
  active: true,
  calls: [],
});
const mintDeps = (w: World): MintDeps => ({ readHint: () => w.hint, readRoute: () => w.route, isMac: false });
const commitDeps = (w: World): CommitDeps => ({
  readHint: () => w.hint,
  readRoute: () => w.route,
  ...(w.active === undefined ? {} : { isActive: () => w.active as boolean }),
  sink: (url) => {
    w.calls.push(url);
  },
});
const input = (over: Partial<MintInput> = {}): MintInput => ({
  event: click(),
  binding: { sha: SHA, path: "src/a.py" },
  target: { path: "src/b.py", line: 7 },
  ...over,
});
const mintNav = (w: World, over: Partial<MintInput> = {}): VerifiedNav => {
  const r = mint(input(over), mintDeps(w));
  if (r === null || r.kind !== "verified-nav") throw new Error("expected a VerifiedNav");
  return r;
};
const URL_B = `/octo/hello/blob/${SHA}/src/b.py#L7`;

describe("mint", () => {
  it("mints a frozen cross-file capability whose url is the exact-commit permalink", () => {
    const nav = mintNav(world());
    expect(nav.url).toBe(URL_B);
    expect(Object.isFrozen(nav)).toBe(true);
    expect(() => {
      (nav as { url: string }).url = "/x/y/blob/z";
    }).toThrow(TypeError);
  });

  it("returns a typed same-file result for the displayed path, with no capability", () => {
    const r = mint(input({ target: { path: "src/a.py", line: 3 } }), mintDeps(world())) as SameFile;
    expect(r).toEqual({ kind: "same-file", line: 3 });
    expect(commit(r as unknown as VerifiedNav, commitDeps(world()))).toBe(false);
  });

  it.each([
    ["untrusted (synthetic) event", { isTrusted: false }],
    ["plain click", { ctrlKey: false }],
    ["usages gesture (alt)", { ctrlKey: false, altKey: true }],
    ["secondary button", { button: 2 }],
    ["already handled", { defaultPrevented: true }],
    ["extra modifier", { shiftKey: true }],
  ])("never mints for %s", (_name, over) => {
    expect(mint(input({ event: click(over) }), mintDeps(world()))).toBeNull();
  });

  it("refuses when the reply binding sha or path differs from the current page hint", () => {
    expect(mint(input({ binding: { sha: SHA2, path: "src/a.py" } }), mintDeps(world()))).toBeNull();
    expect(mint(input({ binding: { sha: SHA, path: "src/z.py" } }), mintDeps(world()))).toBeNull();
  });

  it("refuses with no hint, no route, or a SHA route that disagrees with the hint", () => {
    const noHint = world();
    noHint.hint = null;
    expect(mint(input(), mintDeps(noHint))).toBeNull();
    const noRoute = world();
    noRoute.route = null;
    expect(mint(input(), mintDeps(noRoute))).toBeNull();
    const other = world();
    other.route = { owner: "octo", repo: "hello", key: `${SHA2}/src/a.py`, sha: SHA2 };
    expect(mint(input(), mintDeps(other))).toBeNull();
  });

  it("refuses when a reader throws", () => {
    const deps: MintDeps = {
      ...mintDeps(world()),
      readHint: () => {
        throw new Error("boom");
      },
    };
    expect(mint(input(), deps)).toBeNull();
  });

  it.each([
    ["dot-dot", "../x.py"],
    ["inner dot-dot", "a/../b.py"],
    ["empty segment", "a//b.py"],
    ["leading slash", "/a.py"],
    ["encoded slash", "a%2Fb.py"],
    ["encoded slash lower", "a%2fb.py"],
    ["encoded dot", "a/%2e%2e/b.py"],
    ["encoded backslash", "a%5Cb.py"],
    ["backslash", "a\\b.py"],
    ["NUL", "a\u0000b.py"],
    ["newline", "a\nb.py"],
    ["DEL", "a\u007fb.py"],
    ["lone surrogate", "a\ud800b.py"],
    ["empty", ""],
  ])("refuses malicious target path (%s)", (_name, p) => {
    expect(mint(input({ target: { path: p, line: 7 } }), mintDeps(world()))).toBeNull();
  });

  it.each([0, -1, 1.5, Number.NaN, 1_000_001])("refuses line %s", (line) => {
    expect(mint(input({ target: { path: "src/b.py", line } }), mintDeps(world()))).toBeNull();
  });

  it("builds the url from the verified sha, never a branch name", () => {
    const w = world();
    w.route = { owner: "octo", repo: "hello", key: "feature-x/src/a.py" };
    const nav = mintNav(w);
    expect(nav.url).toBe(URL_B);
    expect(nav.url).not.toContain("feature-x");
    w.calls.length = 0;
    expect(commit(nav, commitDeps(w))).toBe(true);
    expect(w.calls).toEqual([URL_B]);
  });
});

describe("commit", () => {
  it("calls the sink exactly once with the url, synchronously, and returns a plain boolean", () => {
    const w = world();
    const result: unknown = commit(mintNav(w), commitDeps(w));
    expect(w.calls).toEqual([URL_B]); // already called when commit returned
    expect(result).toBe(true);
    expect(typeof (result as { then?: unknown }).then).toBe("undefined");
  });

  it("refuses a forged object, a structural copy and a JSON round trip", () => {
    const w = world();
    const nav = mintNav(w);
    expect(commit({ ...nav }, commitDeps(w))).toBe(false);
    expect(commit(JSON.parse(JSON.stringify(nav)) as VerifiedNav, commitDeps(w))).toBe(false);
    expect(commit(Object.freeze({ ...nav }), commitDeps(w))).toBe(false);
    expect(commit(null as unknown as VerifiedNav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it("refuses a replay: the second commit of the same capability does nothing", () => {
    const w = world();
    const nav = mintNav(w);
    expect(commit(nav, commitDeps(w))).toBe(true);
    expect(commit(nav, commitDeps(w))).toBe(false);
    expect(w.calls).toHaveLength(1);
  });

  it("spends the capability even when a later check refuses it", () => {
    const w = world();
    const nav = mintNav(w);
    w.active = false;
    expect(commit(nav, commitDeps(w))).toBe(false);
    w.active = true;
    expect(commit(nav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
  });

  const route = (over: Partial<RouteView> = {}): RouteView => ({
    owner: "octo",
    repo: "hello",
    key: `${SHA}/src/a.py`,
    sha: SHA,
    ...over,
  });
  const changes: [string, (w: World) => void][] = [
    [
      "hint sha",
      (w) => {
        w.hint = { sha: SHA2, path: "src/a.py" };
      },
    ],
    [
      "hint path",
      (w) => {
        w.hint = { sha: SHA, path: "src/z.py" };
      },
    ],
    [
      "hint gone",
      (w) => {
        w.hint = null;
      },
    ],
    [
      "route owner",
      (w) => {
        w.route = route({ owner: "evil" });
      },
    ],
    [
      "route repo",
      (w) => {
        w.route = route({ repo: "other" });
      },
    ],
    [
      "route key",
      (w) => {
        w.route = route({ key: `${SHA}/src/c.py` });
      },
    ],
    [
      "route sha",
      (w) => {
        w.route = route({ sha: SHA2 });
      },
    ],
    [
      "route turned into a branch route",
      (w) => {
        w.route = { owner: "octo", repo: "hello", key: `${SHA}/src/a.py` };
      },
    ],
    [
      "route gone",
      (w) => {
        w.route = null;
      },
    ],
  ];
  it.each(changes)("refuses when the %s changes between mint and commit", (_name, change) => {
    const w = world();
    const nav = mintNav(w);
    change(w);
    expect(commit(nav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it("refuses when user activation is false or the check is absent", () => {
    const off = world();
    off.active = false;
    expect(commit(mintNav(off), commitDeps(off))).toBe(false);
    const absent = world();
    absent.active = undefined;
    expect(commit(mintNav(absent), commitDeps(absent))).toBe(false);
    expect(off.calls).toEqual([]);
    expect(absent.calls).toEqual([]);
  });

  it("returns false (no throw) when a route reader throws, without calling the sink", () => {
    const w = world();
    const reader = {
      ...commitDeps(w),
      readRoute: () => {
        throw new Error("boom");
      },
    };
    expect(commit(mintNav(w), reader)).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it("returns false and never calls the sink when readHint throws at commit", () => {
    const w = world();
    const nav = mintNav(w);
    const deps = {
      ...commitDeps(w),
      readHint: () => {
        throw new Error("boom");
      },
    };
    expect(commit(nav, deps)).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it("a throwing sink: sink was called once, commit is false, and a retry is refused with no second call", () => {
    const w = world();
    const nav = mintNav(w);
    let sinkCalls = 0;
    const sinkThrows = {
      ...commitDeps(w),
      sink: () => {
        sinkCalls++;
        throw new Error("boom");
      },
    };
    expect(commit(nav, sinkThrows)).toBe(false);
    expect(sinkCalls).toBe(1);
    expect(commit(nav, sinkThrows)).toBe(false);
    expect(commit(nav, commitDeps(w))).toBe(false);
    expect(sinkCalls).toBe(1);
    expect(w.calls).toEqual([]);
  });

  it("is re-entrancy safe: a sink that commits the same capability gets false, sink called once in total", () => {
    const w = world();
    const nav = mintNav(w);
    const inner: boolean[] = [];
    let sinkCalls = 0;
    const deps: CommitDeps = {
      ...commitDeps(w),
      sink: () => {
        sinkCalls++;
        inner.push(commit(nav, deps));
      },
    };
    expect(commit(nav, deps)).toBe(true);
    expect(inner).toEqual([false]);
    expect(sinkCalls).toBe(1);
  });

  it("refuses a Proxy of a minted capability and an object inheriting from it", () => {
    const w = world();
    const nav = mintNav(w);
    expect(commit(new Proxy(nav, {}), commitDeps(w))).toBe(false);
    expect(commit(Object.create(nav) as VerifiedNav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
    expect(commit(nav, commitDeps(w))).toBe(true); // the genuine object was not spent by the refusals
  });

  it("hands the sink a primitive string", () => {
    const w = world();
    let seen: unknown;
    const deps: CommitDeps = {
      ...commitDeps(w),
      sink: (u) => {
        seen = u;
      },
    };
    expect(commit(mintNav(w), deps)).toBe(true);
    expect(typeof seen).toBe("string");
    expect(seen).toBe(URL_B);
  });

  it("refuses when the target path reads differently between mint decision and the stored copy (recompute + equality)", () => {
    const w = world();
    // Reads 1-5 happen while mint validates and builds the url (type check, unsafe check, two in decideNavigation, url path); the
    // 6th is the copy stored in the capability. A getter that changes from the 6th read makes the stored path disagree with nav.url.
    let reads = 0;
    const target = {
      get path() {
        reads++;
        return reads <= 5 ? "src/b.py" : "src/c.py";
      },
      line: 7,
    };
    const nav = mint(input({ target }), mintDeps(w));
    expect(nav?.kind).toBe("verified-nav");
    expect(commit(nav as VerifiedNav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
  });
});

describe("mint via a usages row", () => {
  const plain = (over: Partial<GestureEvent> = {}): GestureEvent => click({ ctrlKey: false, ...over });

  it("a plain trusted activation mints only with via row, and the result commits to the same-commit permalink", () => {
    const w = world();
    expect(mint(input({ event: plain() }), mintDeps(w))).toBeNull(); // no via: only a definition click mints
    const nav = mintNav(w, { event: plain(), via: "row" });
    expect(nav.url).toBe(URL_B);
    expect(commit(nav, commitDeps(w))).toBe(true);
    expect(w.calls).toEqual([URL_B]);
  });

  it("via row still refuses an untrusted, handled, modified or secondary activation", () => {
    const w = world();
    for (const over of [
      { isTrusted: false },
      { defaultPrevented: true },
      { ctrlKey: true },
      { altKey: true },
      { button: 2 },
    ])
      expect(mint(input({ event: plain(over), via: "row" }), mintDeps(w))).toBeNull();
  });

  it("via row keeps every identity check: another binding or a hint-less page mints nothing", () => {
    const w = world();
    expect(
      mint(input({ event: plain(), via: "row", binding: { sha: SHA2, path: "src/a.py" } }), mintDeps(w)),
    ).toBeNull();
    w.hint = null;
    expect(mint(input({ event: plain(), via: "row" }), mintDeps(w))).toBeNull();
  });
});

describe("commit refuses a URL the load would resolve elsewhere", () => {
  it("a literal percent in the target path becomes %25 in the URL and is refused at commit (sink not called)", () => {
    const w = world();
    const nav = mintNav(w, { target: { path: "src/100%.py", line: 7 } });
    expect(nav.url).toContain("%25");
    expect(commit(nav, commitDeps(w))).toBe(false);
    expect(w.calls).toEqual([]);
  });

  it("the same call with an ordinary path commits, so the refusal above is the percent rule and nothing else", () => {
    const w = world();
    expect(commit(mintNav(w), commitDeps(w))).toBe(true);
    expect(w.calls).toEqual([URL_B]);
  });
});

describe("mint with a macOS gesture", () => {
  const macDeps = (w: World): MintDeps => ({ ...mintDeps(w), isMac: true });
  it("mints for Meta+click", () => {
    const r = mint(input({ event: click({ metaKey: true, ctrlKey: false }) }), macDeps(world()));
    expect(r?.kind).toBe("verified-nav");
  });
  it("does not mint for Ctrl+click", () => {
    expect(mint(input({ event: click({ metaKey: false, ctrlKey: true }) }), macDeps(world()))).toBeNull();
  });
  it("does not mint for Meta+click when not macOS", () => {
    expect(mint(input({ event: click({ metaKey: true, ctrlKey: false }) }), mintDeps(world()))).toBeNull();
  });
});

describe("source containment", () => {
  const LAZY = path.dirname(fileURLToPath(import.meta.url));
  const src = fs.readFileSync(path.join(LAZY, "navigate.ts"), "utf8");

  it.each([
    "location",
    ".assign(",
    "history",
    "window.open",
    "chrome.",
    ".runtime",
    "browser",
    "eval",
    "fetch(",
    "://",
  ])("navigate.ts does not contain %j", (word) => {
    expect(src).not.toContain(word);
  });

  it("lintChunk's extension-API and navigation rules report nothing for navigate.ts", () => {
    expect(lintChunk(src).filter((e) => e.includes("extension APIs") || e.includes("navigate"))).toEqual([]);
  });

  it("is imported by no other non-test lazy file than the chunk wiring (boot.ts, usagesWiring.ts)", () => {
    const importers = fs
      .readdirSync(LAZY)
      .filter(
        (f) =>
          f.endsWith(".ts") &&
          !f.endsWith(".test.ts") &&
          f !== "navigate.ts" &&
          f !== "definitionController.ts" &&
          f !== "boot.ts" &&
          f !== "usagesWiring.ts",
      )
      .filter((f) => /from\s+["']\.\/navigate["']/.test(fs.readFileSync(path.join(LAZY, f), "utf8")));
    expect(importers).toEqual([]);
  });
});
