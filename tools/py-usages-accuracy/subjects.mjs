// The pinned subjects of the Python usages accuracy measurement (CIB-45). Each is ONE public repository at ONE full commit (verified with
// `gh api repos/OWNER/REPO/commits/<tag> --jq .sha`), indexed whole (every .py file under 300 kB, tests and docs included) by the real
// indexer through tools/mobile-reader/build.mjs; `subjectFile` is the file whose tappable occurrences are measured.
// The array is also a valid `SETS` export for build.mjs (extra fields are ignored there). hukkin/tomli `_parser.py` is deliberately absent:
// the mobile reader already uses it.
export const SUBJECTS = [
  {
    id: "markupsafe",
    repo: "pallets/markupsafe",
    revision: "28ace20b140d15c083e1cbc163ee6b7778ba098c", // tag 3.0.2
    tag: "3.0.2",
    subjectFile: "src/markupsafe/__init__.py",
    shape: "classes, methods, attributes",
    language: "python",
    dataFile: "data-markupsafe.json",
    include: /\.py$/,
  },
  {
    id: "pluggy",
    repo: "pytest-dev/pluggy",
    revision: "f8aa4a009716a7994f2f6c1947d9fa69feccbdd5", // tag 1.5.0
    tag: "1.5.0",
    subjectFile: "src/pluggy/_manager.py",
    shape: "imports from sibling modules, classes",
    language: "python",
    dataFile: "data-pluggy.json",
    include: /\.py$/,
  },
  {
    id: "idna",
    repo: "kjd/idna",
    revision: "729225d8b0c58bc66bb38d1d0faf281a757ece59", // tag v3.10
    tag: "v3.10",
    subjectFile: "idna/core.py",
    shape: "functions and module-level globals",
    language: "python",
    dataFile: "data-idna.json",
    include: /\.py$/,
  },
];
export const SETS = SUBJECTS;
