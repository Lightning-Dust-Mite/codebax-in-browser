// The fixture repository snapshot and its expected semantic result. Literal on purpose: expectations are (file, line, token, nth
// occurrence on that line) so a reader can check them against the text, and the harness re-verifies that each named token really
// sits at the position it computes. Lines are 1-based and columns 0-based UTF-16, as in src/defShard.ts.

export const IDENTITY = {
  repoId: 424242,
  owner: "fixture-owner",
  repo: "fixture-repo",
  sha: "1234567890abcdef1234567890abcdef12345678",
};

export const FILES = {
  "tsconfig.json": `{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler"
  },
  "include": ["src"]
}
`,
  "src/util.ts": `export function add(a: number, b: number): number {
  return a + b;
}
export class Counter {
  total = 0;
  inc(n: number): void {
    this.total = add(this.total, n);
  }
}
`,
  "src/main.ts": `import { add, Counter } from "./util";

const c = new Counter();
c.inc(add(1, 2));
function shadow(add: number): number {
  return add + 1;
}
export const result = shadow(c.total);
`,
};

/** UTF-16 column of the nth standalone occurrence of `token` on 1-based `line` of `file`; throws when it is not there. */
export function locate(file, line, token, nth = 0) {
  const src = FILES[file]?.split("\n")[line - 1];
  if (src === undefined) throw new Error(`fixture has no ${file}:${line}`);
  const re = new RegExp(`(?<![\\w$])${token.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}(?![\\w$])`, "gu");
  const col = [...src.matchAll(re)].map((m) => m.index)[nth];
  if (col === undefined) throw new Error(`fixture has no occurrence ${nth} of ${token} at ${file}:${line}`);
  return col;
}

const at = (file, line, token, nth = 0) => ({ file, line, token, nth });

/**
 * Each reference (use site) and the definition the real TypeScript analyzer must resolve it to.
 * `to` is the declaration identifier. The shadowed `add` inside `shadow()` must NOT resolve to util.ts.
 */
export const EXPECTED_DEFINITIONS = [
  { from: at("src/main.ts", 1, "add"), to: at("src/util.ts", 1, "add") },
  { from: at("src/main.ts", 1, "Counter"), to: at("src/util.ts", 4, "Counter") },
  { from: at("src/main.ts", 3, "Counter"), to: at("src/util.ts", 4, "Counter") },
  { from: at("src/main.ts", 4, "add"), to: at("src/util.ts", 1, "add") },
  { from: at("src/main.ts", 4, "inc"), to: at("src/util.ts", 6, "inc") },
  { from: at("src/main.ts", 6, "add"), to: at("src/main.ts", 5, "add") }, // the parameter, not util.add
  { from: at("src/main.ts", 8, "shadow"), to: at("src/main.ts", 5, "shadow") },
  { from: at("src/main.ts", 8, "total"), to: at("src/util.ts", 5, "total") },
  { from: at("src/util.ts", 2, "a"), to: at("src/util.ts", 1, "a") },
  { from: at("src/util.ts", 7, "add"), to: at("src/util.ts", 1, "add") },
];

/**
 * Occurrences resolving to `util.ts` `add`, as an exact set across all shards: the three use sites and the declaration identifier itself
 * (the indexer lists a declaration as an occurrence of itself, observed in the first hosted run). The shadowed `add` in `shadow()`
 * must be absent: it resolves to its own parameter, not to this declaration.
 */
export const EXPECTED_REFERENCES = {
  target: at("src/util.ts", 1, "add"),
  sites: [
    at("src/util.ts", 1, "add"),
    at("src/main.ts", 1, "add"),
    at("src/main.ts", 4, "add"),
    at("src/util.ts", 7, "add"),
  ],
};

/**
 * The partial-index variant (CIB-91, ADR-0007 addendum of 2026-12-07): the same repository at another commit, whose tsconfig `extends` a
 * package that is not in the snapshot. The indexer cannot see that base, so the build ends partial; it is stored flagged partial and is never
 * served as a hit. Source files are identical to FILES, so the (file, line, token) positions above are the same here.
 */
export const PARTIAL_IDENTITY = { ...IDENTITY, sha: "fedcba0987654321fedcba0987654321fedcba09" };
export const PARTIAL_FILES = {
  ...FILES,
  "tsconfig.json": `{
  "extends": "@scope/missing-base/tsconfig.json",
  "include": ["src"]
}
`,
  // CIB-97 (ADR-0016 Tier A): the same file with an explicit `./util.js` specifier, the one import form the eligibility pass can prove under
  // every module resolution. Only the text AFTER the names changes, so every (file, line, token) position above still holds. Line 1 `add` and
  // `Counter` are then Tier A (served from this partial index when the build switch is on); line 4 `inc` is a member access (never served).
  "src/main.ts": FILES["src/main.ts"].replace('"./util"', '"./util.js"'),
};
/** What a Tier A build serves from the partial fixture: the definition of `add` used at src/main.ts line 4, in ANOTHER file. */
export const TIER_A_CLICK = { file: "src/main.ts", line: 4, token: "add", targetFile: "src/util.ts", targetLine: 1 };
/** A token the partial index never serves (a member access): the click must say the partial-index text. */
export const TIER_A_MEMBER = { file: "src/main.ts", line: 4, token: "inc" };
