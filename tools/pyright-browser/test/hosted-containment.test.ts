import { describe, expect, it } from "vitest";
import { HOSTED_TIMEOUT_S, HOSTED_TOOLS, haveHostedTools, hostedWrap, NOBODY } from "../src/hosted-containment.ts";

describe("hostedWrap", () => {
  const [cmd, args] = hostedWrap(["/n/node", "--permission", "-e", "1"]);
  it("goes through sudo and creates the network namespace before dropping privileges", () => {
    expect(cmd).toBe(HOSTED_TOOLS.sudo);
    expect(args.slice(0, 3)).toEqual(["-n", HOSTED_TOOLS.unshare, "--net"]);
    expect(args.indexOf(HOSTED_TOOLS.setpriv)).toBeGreaterThan(args.indexOf("--net"));
  });
  it("drops to the unprivileged uid and gid with no groups, no capabilities and no_new_privs", () => {
    const wanted = [
      `--reuid=${NOBODY}`,
      `--regid=${NOBODY}`,
      "--clear-groups",
      "--no-new-privs",
      "--bounding-set=-all",
      "--inh-caps=-all",
    ];
    for (const a of wanted) expect(args).toContain(a);
    expect(NOBODY).not.toBe(0);
  });
  it("runs the inner command last, with a scrubbed environment, and unchanged", () => {
    expect(args.slice(-4)).toEqual(["/n/node", "--permission", "-e", "1"]);
    expect(args.slice(args.indexOf(HOSTED_TOOLS.env), args.indexOf(HOSTED_TOOLS.timeout))).toEqual([
      HOSTED_TOOLS.env,
      "-i",
      "PATH=/usr/bin:/bin",
      "LANG=C",
    ]);
  });
  it("bounds the process: SIGKILL escalation after the time limit and caps on processes, files and file size", () => {
    const t = args.indexOf(HOSTED_TOOLS.timeout);
    expect(args.slice(t, t + 4)).toEqual([HOSTED_TOOLS.timeout, "-k", "5", String(HOSTED_TIMEOUT_S)]);
    for (const a of ["--nproc=512", "--nofile=256", "--fsize=67108864"]) expect(args).toContain(a);
    expect(args.indexOf(HOSTED_TOOLS.prlimit)).toBeLessThan(args.indexOf("/n/node"));
  });
  it("never passes a flag that would widen or skip the sandbox", () => {
    expect(args.join(" ")).not.toMatch(/--allow-net|--no-sandbox|unsafe|--map-root-user/);
  });
});

describe("haveHostedTools", () => {
  it("requires every tool", () => {
    expect(haveHostedTools(() => true)).toBe(true);
    for (const t of Object.values(HOSTED_TOOLS)) expect(haveHostedTools((p) => p !== t)).toBe(false);
  });
});
