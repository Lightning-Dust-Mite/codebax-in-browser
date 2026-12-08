// THIRD-PARTY-NOTICES.txt of the built extension (CIB-77, licence actions A2, A3, A5, A6). Build-time only: node built-ins, no
// dependencies, and not shipped (nothing under src/ imports it).
//
// The notices file is rendered deterministically (no timestamps, LF only, fixed order) from three inputs: the table below, the
// Pyright pin of py-engine.lock.json, and the licence texts committed under `third-party/`. Each text is hash-pinned in
// `py-engine.lock.json` (`notices.sources`) and so is the rendered file (`notices.sha256`, `notices.bytes`), so a changed text, a
// changed table or a changed pin fails `noticesProblems` until a reviewer updates the lock.
//
// What the table claims, and how far that is verified:
//   - Pyright, the CodeBax overlay and typeshed stdlib: the pinned checkout (lock `pyright`) and its typeshed (`notices.typeshedCommit`).
//   - The npm packages: the packages the overlay engine entry statically reaches (value imports, after TypeScript's import elision,
//     starting at `codebaxEngine.ts`, plus the rspack ProvidePlugin and fallback entries `process`, `buffer`, `path-browserify`) and
//     their dependencies in the pinned pnpm-lock.yaml, plus the rspack runtime the bundle carries. The npm part is an upper bound on
//     what the bundler can include (tree shaking can only remove code). A hosted rspack module report for the same bundle is NOT_VERIFIED (planned, see the inventory document).
//   - TypeScript: the compiler is bundled into the offscreen document in every build, with or without the Python engine.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { browserFromArgs, outputDirFor } from "./targetBrowser.ts";

export const NOTICES_FILE = "THIRD-PARTY-NOTICES.txt";

const here = path.dirname(fileURLToPath(import.meta.url));
export const THIRD_PARTY_DIR = path.resolve(here, "..", "third-party");
const LOCK_FILE = path.resolve(here, "..", "py-engine.lock.json");

export type Component = {
  name: string;
  version: string;
  /** SPDX expression as declared by the component. */
  licence: string;
  source: string;
  /** Why it is in the build output, and when. */
  role: string;
  /** Files under `third-party/` holding the licence text(s), in order. */
  texts: readonly string[];
};

/** What the lock pins for the notices file (`py-engine.lock.json` -> `notices`). */
export type NoticesLock = {
  file: string;
  sha256: string;
  bytes: number;
  typeshedCommit: string;
  /** sha256 of each committed licence text under `third-party/`, by file name. */
  sources: Record<string, string>;
};
export type NoticesLockHolder = { pyright: { version: string; commit: string }; notices?: NoticesLock };
export type Pins = { pyrightVersion: string; pyrightCommit: string; typeshedCommit: string };

const VSCODE_LS = "https://github.com/Microsoft/vscode-languageserver-node";
const ENGINE_ROLE = "Python engine (pyright/codebaxEngine.js)";

/** Components that depend on the lock's pins are built by `components`; the rest are fixed here. */
const NPM_COMPONENTS: readonly Component[] = [
  {
    name: "base64-js",
    version: "1.5.1",
    licence: "MIT",
    source: "https://github.com/beatgammit/base64-js",
    role: `${ENGINE_ROLE}: dependency of buffer`,
    texts: ["npm-base64-js-1.5.1.txt"],
  },
  {
    name: "buffer",
    version: "6.0.3",
    licence: "MIT",
    source: "https://github.com/feross/buffer",
    role: `${ENGINE_ROLE}: Buffer provider (rspack ProvidePlugin)`,
    texts: ["npm-buffer-6.0.3.txt"],
  },
  {
    name: "ieee754",
    version: "1.2.1",
    licence: "BSD-3-Clause",
    source: "https://github.com/feross/ieee754",
    role: `${ENGINE_ROLE}: dependency of buffer`,
    texts: ["npm-ieee754-1.2.1.txt"],
  },
  {
    name: "path-browserify",
    version: "1.0.1",
    licence: "MIT",
    source: "https://github.com/browserify/path-browserify",
    role: `${ENGINE_ROLE}: replacement for the Node path module`,
    texts: ["npm-path-browserify-1.0.1.txt"],
  },
  {
    name: "process",
    version: "0.11.10",
    licence: "MIT",
    source: "https://github.com/defunctzombie/node-process",
    role: `${ENGINE_ROLE}: process shim (rspack alias and ProvidePlugin)`,
    texts: ["npm-process-0.11.10.txt"],
  },
  {
    name: "@rspack/core",
    version: "2.2.2",
    licence: "MIT",
    source: "https://github.com/web-infra-dev/rspack",
    role: `${ENGINE_ROLE}: bundler runtime code emitted into the bundle (a build tool, listed for the code it leaves in the output)`,
    texts: ["npm-rspack-core-2.2.2.txt"],
  },
  {
    name: "vscode-jsonrpc",
    version: "9.0.1",
    licence: "MIT",
    source: VSCODE_LS,
    role: `${ENGINE_ROLE}: language-server protocol runtime`,
    texts: ["npm-vscode-jsonrpc-9.0.1.txt"],
  },
  {
    name: "vscode-languageserver",
    version: "10.1.0",
    licence: "MIT",
    source: VSCODE_LS,
    role: `${ENGINE_ROLE}: language-server protocol runtime`,
    texts: ["npm-vscode-languageserver-10.1.0.txt"],
  },
  {
    name: "vscode-languageserver-protocol",
    version: "3.18.2",
    licence: "MIT",
    source: VSCODE_LS,
    role: `${ENGINE_ROLE}: language-server protocol runtime`,
    texts: ["npm-vscode-languageserver-protocol-3.18.2.txt"],
  },
  {
    name: "vscode-languageserver-textdocument",
    version: "1.0.13",
    licence: "MIT",
    source: VSCODE_LS,
    role: `${ENGINE_ROLE}: text document model`,
    texts: ["npm-vscode-languageserver-textdocument-1.0.13.txt"],
  },
  {
    name: "vscode-languageserver-types",
    version: "3.18.0",
    licence: "MIT",
    source: VSCODE_LS,
    role: `${ENGINE_ROLE}: language-server protocol types`,
    texts: ["npm-vscode-languageserver-types-3.18.0.txt"],
  },
  {
    name: "vscode-uri",
    version: "3.1.0",
    licence: "MIT",
    source: "https://github.com/microsoft/vscode-uri",
    role: `${ENGINE_ROLE}: URI handling`,
    texts: ["npm-vscode-uri-3.1.0.txt"],
  },
];

export function components(pins: Pins): Component[] {
  const all: Component[] = [
    {
      name: "Pyright",
      version: `${pins.pyrightVersion} (commit ${pins.pyrightCommit})`,
      licence: "MIT",
      source: "https://github.com/microsoft/pyright",
      role: `${ENGINE_ROLE}: the CodeBax overlay adds an entry point, a read-only snapshot file system and a build configuration to the unmodified Pyright source tree`,
      texts: ["pyright-LICENSE.txt"],
    },
    {
      name: "typeshed (standard library stubs)",
      version: `commit ${pins.typeshedCommit}`,
      licence: "Apache-2.0 AND MIT",
      source: "https://github.com/python/typeshed",
      role: "Python engine (pyright/typeshed-stdlib.js): the stdlib/*.pyi stubs and stdlib/VERSIONS, repackaged unchanged as JavaScript string values",
      texts: ["typeshed-LICENSE.txt"],
    },
    {
      name: "TypeScript",
      version: "5.9.3",
      licence: "Apache-2.0",
      source: "https://github.com/microsoft/TypeScript",
      role: "TypeScript compiler and its packed lib.*.d.ts files in the offscreen document (every build)",
      texts: ["typescript-LICENSE.txt", "typescript-ThirdPartyNoticeText.txt"],
    },
    ...NPM_COMPONENTS,
  ];
  const key = (c: Component): string => `${c.name.toLowerCase()} ${c.version}`;
  return all.sort((a, b) => {
    if (key(a) === key(b)) return 0;
    return key(a) < key(b) ? -1 : 1;
  });
}

/** Every licence text file the table names, sorted. */
export function sourceFiles(pins: Pins): string[] {
  return [...new Set(components(pins).flatMap((c) => c.texts))].sort();
}

const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const RULE = "=".repeat(78);

/** The notices text. `read` returns the committed text of one file under `third-party/`. */
export function renderNotices(pins: Pins, read: (file: string) => string): string {
  const list = components(pins);
  const lines: string[] = [
    "THIRD-PARTY NOTICES",
    "",
    "Codebax in Browser is licensed under the Apache License 2.0 (LICENSE in the source repository,",
    "https://github.com/Lightning-Dust-Mite/codebax-in-browser).",
    "",
    "This extension contains or ships the third-party software listed below. The licence text of each component follows",
    "the list.",
    "",
    "The Python components (Pyright, typeshed and the npm packages marked Python engine) are present only in builds that",
    "contain pyright/codebaxEngine.js and pyright/typeshed-stdlib.js; this notice file is the same in every build. The",
    "TypeScript compiler is present in every build.",
    "",
    "The npm packages are the ones the Python engine bundle statically reaches in the pinned Pyright build (an upper bound",
    "of the npm code it contains) plus the bundler runtime. Licence texts are reproduced as published, with line endings",
    "normalised to LF. This is a notice, not legal advice.",
    "",
    "Components",
    "",
  ];
  for (const c of list) lines.push(`- ${c.name} ${c.version}, ${c.licence}`);
  for (const c of list) {
    lines.push("", RULE, `${c.name} ${c.version}`, `Licence: ${c.licence}`);
    lines.push(`Source: ${c.source}`, `Used for: ${c.role}`);
    for (const file of c.texts) {
      const text = read(file);
      lines.push("", `Licence text (${file}):`, "", text.endsWith("\n") ? text.slice(0, -1) : text);
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Reads the committed licence texts as UTF-8; a carriage return is an error (the texts are LF, see .gitattributes). */
export function readThirdParty(file: string, dir = THIRD_PARTY_DIR): string {
  const text = fs.readFileSync(path.join(dir, file), "utf8");
  if (text.includes("\r")) throw new Error(`third-party/${file} contains a carriage return`);
  return text;
}

export function pinsOf(lock: NoticesLockHolder): Pins | string {
  if (lock.notices === undefined) return "lock: notices is missing (py-engine.lock.json)";
  return {
    pyrightVersion: lock.pyright.version,
    pyrightCommit: lock.pyright.commit,
    typeshedCommit: lock.notices.typeshedCommit,
  };
}

export type NoticesCheck = { problems: string[]; lines: string[] };

/**
 * Judge the notices file of the build output `outDir` against the lock: the file exists as a regular file, the committed licence
 * texts equal the locked hashes, the rendering of those texts and the lock pins equals the locked sha256 and size, and the file in
 * the output is byte-equal to that rendering. Fails closed: any missing, unreadable or different input is a problem.
 */
export function noticesProblems(
  outDir: string,
  lock: NoticesLockHolder,
  thirdPartyDir = THIRD_PARTY_DIR,
): NoticesCheck {
  const problems: string[] = [];
  const lines: string[] = [];
  const pins = pinsOf(lock);
  const want = lock.notices;
  if (typeof pins === "string" || want === undefined) return { problems: [String(pins)], lines };
  if (want.file !== NOTICES_FILE) problems.push(`lock: notices.file must be ${NOTICES_FILE}`);
  if (!/^[0-9a-f]{40}$/.test(want.typeshedCommit)) problems.push("lock: notices.typeshedCommit must be 40 hex digits");
  const files = sourceFiles(pins);
  for (const f of Object.keys(want.sources))
    if (!files.includes(f)) problems.push(`lock: notices.sources lists ${f}, which no component uses`);
  const texts = new Map<string, string>();
  for (const f of files) {
    const pinned = want.sources[f];
    if (pinned === undefined) {
      problems.push(`lock: notices.sources has no sha256 for third-party/${f}`);
      continue;
    }
    try {
      const text = readThirdParty(f, thirdPartyDir);
      if (sha256(text) !== pinned) problems.push(`third-party/${f}: sha256 ${sha256(text)} != locked ${pinned}`);
      texts.set(f, text);
    } catch (e) {
      problems.push(`third-party/${f}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (problems.length > 0) return { problems: problems.map((p) => `notices: ${p}`), lines };
  const rendered = renderNotices(pins, (f) => texts.get(f) ?? "");
  const renderedSha = sha256(rendered);
  const renderedBytes = Buffer.byteLength(rendered, "utf8");
  if (renderedSha !== want.sha256)
    problems.push(`rendered ${NOTICES_FILE} sha256 ${renderedSha} != locked ${want.sha256}`);
  if (renderedBytes !== want.bytes)
    problems.push(`rendered ${NOTICES_FILE} is ${renderedBytes} bytes, locked ${want.bytes}`);
  const target = path.join(outDir, NOTICES_FILE);
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (st === undefined) problems.push(`${NOTICES_FILE} is missing from the build output`);
  else if (!st.isFile()) problems.push(`${NOTICES_FILE} in the build output is not a regular file`);
  else {
    const actual = fs.readFileSync(target);
    const actualSha = sha256(actual);
    if (actualSha !== want.sha256)
      problems.push(`${NOTICES_FILE} in the build output has sha256 ${actualSha}, locked ${want.sha256}`);
    if (actual.length !== want.bytes)
      problems.push(`${NOTICES_FILE} in the build output is ${actual.length} bytes, locked ${want.bytes}`);
    if (problems.length === 0) lines.push(`notices: ${NOTICES_FILE} present, sha256 and size equal the lock`);
  }
  return { problems: problems.map((p) => `notices: ${p}`), lines };
}

export type WriteResult = { ok: boolean; lines: string[] };

/** Writes the rendered notices into `outDir`. Refuses a symlinked destination (a link would write outside the build output). */
export function writeNotices(outDir: string, lock: NoticesLockHolder, thirdPartyDir = THIRD_PARTY_DIR): WriteResult {
  const pins = pinsOf(lock);
  if (typeof pins === "string") return { ok: false, lines: [`notices: ${pins}`] };
  const target = path.join(outDir, NOTICES_FILE);
  for (const p of [outDir, target])
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true)
      return { ok: false, lines: [`notices: destination ${p} is a symlink`] };
  try {
    const text = renderNotices(pins, (f) => readThirdParty(f, thirdPartyDir));
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(target, text);
    return { ok: true, lines: [`notices: wrote ${target} (${Buffer.byteLength(text, "utf8")} bytes)`] };
  } catch (e) {
    return { ok: false, lines: [`notices: ${e instanceof Error ? e.message : String(e)}`] };
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = outputDirFor(browserFromArgs(process.argv.slice(2)));
  const lock = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8")) as NoticesLockHolder;
  const r = writeNotices(outDir, lock);
  for (const l of r.lines) (r.ok ? console.log : console.error)(l);
  process.exitCode = r.ok ? 0 : 1;
}
