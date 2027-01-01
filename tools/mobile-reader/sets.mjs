// The reader's data sets. Each is ONE pinned public repo at ONE full commit, indexed at build time by the real RefWing indexer for
// its language. The first entry is the default (the URL without `?set=` keeps showing it, unchanged).
export const SETS = [
  {
    id: "mitt",
    label: "developit/mitt (TypeScript)",
    repo: "developit/mitt",
    revision: "6b41670516ed8e8b738612f60491995470aa63b3",
    language: "typescript",
    dataFile: "data.json",
  },
  {
    id: "tomli",
    label: "hukkin/tomli (Python, experimental)",
    repo: "hukkin/tomli",
    revision: "36ef51d6a5a55e0eca077b58695390d041061bd4", // tag 2.0.1; verified against the GitHub API
    language: "python",
    dataFile: "data-tomli.json",
    include: /^src\/tomli\/[^/]+\.py$/, // the 4 source files; tests, fuzzer and benchmarks are not part of the reader
  },
];
