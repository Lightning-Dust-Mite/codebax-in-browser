// Extension point of the github.com fixture phase (CIB-27). Each `extras/<name>.mjs` exports `run(env)`; the phase runs them in file-name
// order at ONE point: after the Alt-click usages step, while the indexed fixture page is alive and the chunk is loaded, before the
// negative controls and the definition click that navigates the page away. An extra owns its own assertions and steps (through `env`),
// must leave the page as it found it (close what it opened, remove what it injected) and must not navigate. A throwing extra is reported
// as a FAILED assertion, never skipped silently. Adding evidence is adding a file here, so independent additions do not conflict.

import fs from "node:fs";

/** Names (sorted) of the extras in `dir`. */
export function extraFiles(dir) {
  if (!fs.existsSync(dir)) return []; // no extras yet
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .sort();
}

/**
 * Run every extra in `dir` against `env`. `env.assertion(id, ok, detail)` records a failure for an extra that throws or has no `run`.
 * @returns {Promise<string[]>} the names that were run
 */
export async function runPhaseExtras(env, dir) {
  const ran = [];
  for (const file of extraFiles(dir)) {
    const id = `extra-${file.replace(/\.mjs$/, "")}-ran`;
    try {
      const mod = await import(new URL(file, dir).href);
      if (typeof mod.run !== "function") {
        env.assertion(id, false, "the extra exports no run(env)");
        continue;
      }
      await mod.run(env);
      ran.push(file);
    } catch (e) {
      env.assertion(id, false, String(e?.stack ?? e).slice(0, 600));
    }
  }
  return ran;
}
