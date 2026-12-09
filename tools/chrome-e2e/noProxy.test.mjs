// Hardening pin: --host-resolver-rules applies only to direct connections, so a harness that relies on it to keep traffic on the machine
// must also launch Chrome with --no-proxy-server (otherwise a system or PAC proxy receives CONNECT github.com:443). Hosted Linux runners
// have no proxy, so this is hardening, not a behaviour fix. Source-level pin: every launch-arg site that sets a resolver rule sets the flag.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESSES = ["run.mjs", "phaseTiming.mjs", "tierATiming.mjs", "productPathLib.mjs"];
const count = (s, needle) => s.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && l.includes(needle)).length;

for (const f of HARNESSES)
  test(`${f}: every resolver-rule launch also passes --no-proxy-server`, () => {
    const src = fs.readFileSync(path.join(here, f), "utf8");
    const rules = count(src, "--host-resolver-rules");
    assert.ok(rules >= 1, `${f} no longer sets a resolver rule: update this pin`);
    assert.ok(count(src, '"--no-proxy-server"') >= rules, `${f} sets a resolver rule without --no-proxy-server`);
  });
