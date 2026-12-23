import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { ROOT } from "./lib.mjs";
import { createProbeRegistry } from "./seededProbe.mjs";

// Seeded-error checks (CIB-38 acceptance: "CI fails on a seeded lint/type error in tools"). They prove the tool configuration
// rejects a seeded error in each maintained tools/ directory locally; they do not prove that the hosted CI step runs it.

// Probe files are written into the real tree (the configs only apply there). Each path is claimed exclusively (O_EXCL) before it is
// tracked, so a pre-existing file makes the test fail without being written or removed. Writes go through the claimed descriptor
// and every tool run is bracketed by an identity check, so a file that replaces a probe is never written, read as a verdict or
// removed. Claimed probes are removed in `finally`, and also on exit and on SIGINT/SIGTERM. Residual risks: SIGKILL or a power
// loss can leave an untracked seeded*Probe.* file behind (the next run then fails on the claim and the leftover must be removed
// by its owner); the identity check and the removal are separate system calls (see seededProbe.mjs).
const probes = createProbeRegistry();
const cleanup = () => probes.releaseAll();
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, () => {
    cleanup();
    process.exit(130);
  });

const biome = path.join(ROOT, "node_modules/.bin/biome");
const tsc = path.join(ROOT, "node_modules/.bin/tsc");
const needsTools = !existsSync(biome) || !existsSync(tsc);

const biomeDirs = JSON.parse(readFileSync(path.join(ROOT, "biome.json"), "utf8"))
  .files.includes.filter((i) => /^tools\/[^/]+\/\*\*$/.test(i))
  .map((i) => i.slice(0, -3));

test("the Biome include list keeps every maintained tools directory", () => {
  const expected = [
    "bench",
    "chrome-e2e",
    "fixture-preview",
    "panel-driver",
    "pyright-browser",
    "quality-gates",
    "scorer",
    "ticket-id",
  ];
  for (const t of expected) assert.ok(biomeDirs.includes(`tools/${t}`), `biome.json no longer includes tools/${t}`);
});

// Every tool run is bracketed by identity checks so a verdict is never read from a file that replaced the claimed probe.
const bracketed = (file, run) => {
  probes.verify(file);
  const result = run();
  probes.verify(file);
  return result;
};
const lint = (file) =>
  bracketed(file, () => spawnSync(biome, ["check", "--error-on-warnings", file], { cwd: ROOT, encoding: "utf8" }));

for (const dir of biomeDirs) {
  test(`biome rejects a seeded lint error and accepts a clean control in ${dir}`, { skip: needsTools }, () => {
    const probe = path.join(ROOT, dir, "seededLintProbe.mjs");
    probes.claim(probe);
    try {
      probes.write(probe, "export const a = 1;\n");
      assert.equal(lint(probe).status, 0, "clean control must pass");
      probes.write(probe, "debugger;\nexport const a = 1;\n");
      const r = lint(probe);
      assert.notEqual(r.status, 0, "seeded `debugger` must fail");
      assert.match(r.stdout + r.stderr, /noDebugger/);
    } finally {
      probes.release(probe);
    }
  });
}

const typedPackages = ["tools/bench/src", "tools/pyright-browser/src", "tools/scorer"];
for (const dir of typedPackages) {
  test(`tsc rejects a seeded type error in ${dir}`, { skip: needsTools }, () => {
    const probe = path.join(ROOT, dir, "seededTypeProbe.ts");
    probes.claim(probe);
    const pkg = path.join(ROOT, dir.replace(/\/src$/, ""));
    const check = () => bracketed(probe, () => spawnSync(tsc, ["--noEmit"], { cwd: pkg, encoding: "utf8" }));
    try {
      probes.write(probe, "export const n: number = 1;\n");
      assert.equal(check().status, 0, "clean control must pass");
      probes.write(probe, 'export const n: number = "not a number";\n');
      const r = check();
      assert.notEqual(r.status, 0, "seeded type error must fail");
      assert.match(r.stdout, /seededTypeProbe\.ts/);
    } finally {
      probes.release(probe);
    }
  });
}

test("the seeded probes leave no file behind", () => {
  const out = execFileSync("git", ["status", "--porcelain", "--", "tools"], { cwd: ROOT, encoding: "utf8" });
  assert.doesNotMatch(out, /seeded(?:Lint|Type)Probe/);
});
