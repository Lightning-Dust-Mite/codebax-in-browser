import { describe, expect, it } from "vitest";
import { confirmPair, parsePrFilesUrl } from "./prView";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const OTHER = "c".repeat(40);

describe("parsePrFilesUrl", () => {
  it("accepts exactly the whole-PR files view and ignores query and hash", () => {
    expect(parsePrFilesUrl("https://github.com/o/r/pull/12/files")).toEqual({
      ok: true,
      route: { owner: "o", repo: "r", number: 12 },
    });
    expect(parsePrFilesUrl("https://github.com/o/r/pull/12/files?w=1#diff-abc")).toMatchObject({ ok: true });
  });

  const rows: [string, string, string][] = [
    ["conversation tab", "https://github.com/o/r/pull/12", "unsupported-view"],
    ["commits tab", "https://github.com/o/r/pull/12/commits", "unsupported-view"],
    ["single commit view", `https://github.com/o/r/pull/12/commits/${HEAD}`, "unsupported-view"],
    ["range view", `https://github.com/o/r/pull/12/files/${BASE}..${HEAD}`, "unsupported-view"],
    ["trailing segment after files", "https://github.com/o/r/pull/12/files/x", "unsupported-view"],
    ["blob view", `https://github.com/o/r/blob/${HEAD}/a.ts`, "not-pr-view"],
    ["other host", "https://gitlab.com/o/r/pull/12/files", "not-pr-view"],
    ["http scheme", "http://github.com/o/r/pull/12/files", "not-pr-view"],
    ["credentials in url", "https://u:p@github.com/o/r/pull/12/files", "not-pr-view"],
    ["explicit port", "https://github.com:8443/o/r/pull/12/files", "not-pr-view"],
    ["zero PR number", "https://github.com/o/r/pull/0/files", "bad-input"],
    ["leading-zero PR number", "https://github.com/o/r/pull/012/files", "bad-input"],
    ["non-numeric PR number", "https://github.com/o/r/pull/x/files", "bad-input"],
    ["oversized PR number", "https://github.com/o/r/pull/1234567890/files", "bad-input"],
    ["bad owner", "https://github.com/-o/r/pull/12/files", "bad-input"],
    ["not a url", "not a url", "bad-input"],
  ];
  it.each(rows)("refuses %s", (_name, href, reason) => {
    expect(parsePrFilesUrl(href)).toEqual({ ok: false, reason });
  });
});

describe("confirmPair", () => {
  const confirmed = { mergeBaseSha: BASE, headSha: HEAD };

  it("binds the pair only when the page head equals the confirmed head", () => {
    expect(confirmPair({ headSha: HEAD }, confirmed)).toEqual({ ok: true, pair: { mergeBaseSha: BASE, headSha: HEAD } });
  });

  it("is stale when the page head differs from the confirmed head, never upgrading silently", () => {
    expect(confirmPair({ headSha: OTHER }, confirmed)).toEqual({ ok: false, reason: "stale" });
  });

  it("refuses everything when the repository did not confirm a pair", () => {
    expect(confirmPair({ headSha: HEAD }, undefined)).toEqual({ ok: false, reason: "unconfirmed" });
  });

  it("refuses the whole pair when the base is not confirmed", () => {
    expect(confirmPair({ headSha: HEAD }, { headSha: HEAD })).toEqual({ ok: false, reason: "missing-base" });
  });

  it("never takes the base from the page", () => {
    const hinted = { headSha: HEAD, mergeBaseSha: OTHER } as { headSha: string };
    expect(confirmPair(hinted, { headSha: HEAD })).toEqual({ ok: false, reason: "missing-base" });
    expect(confirmPair(hinted, confirmed)).toEqual({ ok: true, pair: { mergeBaseSha: BASE, headSha: HEAD } });
  });

  const bad: [string, unknown, { headSha?: unknown; mergeBaseSha?: unknown }][] = [
    ["abbreviated page head", { headSha: HEAD.slice(0, 7) }, confirmed],
    ["upper-case page head", { headSha: HEAD.toUpperCase() }, confirmed],
    ["missing page head", {}, confirmed],
    ["non-string page head", { headSha: 7 }, confirmed],
    ["null hint", null, confirmed],
    ["malformed confirmed head", { headSha: HEAD }, { mergeBaseSha: BASE, headSha: "zz" }],
    ["malformed confirmed base", { headSha: HEAD }, { mergeBaseSha: "zz", headSha: HEAD }],
    ["non-string confirmed base", { headSha: HEAD }, { mergeBaseSha: 1, headSha: HEAD }],
  ];
  it.each(bad)("refuses %s as bad-sha", (_name, hint, conf) => {
    expect(confirmPair(hint as { headSha?: unknown }, conf)).toEqual({ ok: false, reason: "bad-sha" });
  });

  it("refuses a pair whose base equals its head", () => {
    expect(confirmPair({ headSha: HEAD }, { mergeBaseSha: HEAD, headSha: HEAD })).toEqual({
      ok: false,
      reason: "degenerate-pair",
    });
  });
});
