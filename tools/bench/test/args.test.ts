import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";

const base = ["--mode", "normal", "--cycles", "3", "--pyright", "/p", "--out", "/o.json", "--chrome", "/c"];

describe("parseArgs", () => {
  it("parses a valid command line with defaults", () => {
    const a = parseArgs(base, {});
    expect(a).toMatchObject({ mode: "normal", cycles: 3, pyright: "/p", out: "/o.json", chrome: "/c", headed: false });
    expect(a.timeoutMs).toBe(200_000 + 5 * 90_000);
  });
  it("accepts the matched-control mode", () => {
    expect(parseArgs(["--mode", "control_keepalive", ...base.slice(2)], {}).mode).toBe("control_keepalive");
  });
  it("takes chrome from CHROME_PATH and honours --headed and --timeout-ms", () => {
    const argv = base.filter((_, i) => i < 8).concat(["--headed", "--timeout-ms", "5000"]);
    const a = parseArgs(argv, { CHROME_PATH: "/env/chrome" });
    expect(a).toMatchObject({ chrome: "/env/chrome", headed: true, timeoutMs: 5000 });
  });
  it.each([
    [["--mode", "bogus", "--cycles", "1", "--pyright", "p", "--out", "o", "--chrome", "c"], "unknown --mode"],
    [["--mode", "normal", "--cycles", "0", "--pyright", "p", "--out", "o", "--chrome", "c"], "--cycles"],
    [["--mode", "normal", "--cycles", "x", "--pyright", "p", "--out", "o", "--chrome", "c"], "--cycles"],
    [
      ["--mode", "normal", "--cycles", "1", "--pyright", "p", "--out", "--headed", "--chrome", "c"],
      "--out needs a value",
    ],
    [
      ["--mode", "normal", "--cycles", "1", "--pyright", "p", "--out", "o", "--chrome", "c", "--timeout-ms", "abc"],
      "--timeout-ms",
    ],
    [["--mode", "normal", "--cycles", "1", "--pyright", "p", "--out", "o"], "missing --chrome"],
    [["--cycles", "1", "--pyright", "p", "--out", "o", "--chrome", "c"], "missing --mode"],
  ])("rejects bad input %#", (argv, fragment) => {
    expect(() => parseArgs(argv, {})).toThrow(fragment);
  });
});
