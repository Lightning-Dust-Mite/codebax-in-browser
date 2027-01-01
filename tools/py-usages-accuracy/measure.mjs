// Measures the accuracy of RefWing's Python definitions and usages on the pinned subjects (CIB-45).
//
//   node tools/py-usages-accuracy/measure.mjs --python <venv>/bin/python --work <dir> --out <report dir> [--reuse-data]
//   --reuse-data: skip step 1 and read the data files a previous run left in <dir>/data (iterating on the ground truth only)
//
// 1. The REAL indexer: tools/mobile-reader/build.mjs (CBX_SETS_MODULE=subjects.mjs, data files only) runs the extension's Python indexer
//    over the pinned Pyright engine, exactly as the reader does. Nothing is re-implemented here.
// 2. Ground truth: ground_truth.py under the isolated venv (`python -I`), Jedi plus an AST resolver, over the same file set.
// 3. The extension's answers are read the way the panel reads them: CBXS `lookup` for definitions, CBXR `usagesOf` + `usagesState` for
//    usages and their state; the state comes from the snapshot's own coverage record.
// 4. compare.mjs turns both into counts; the report is written with stable key order and sanitized paths.
// Network: one unauthenticated tarball GET per subject (codeload.github.com) inside build.mjs, cached under ~/.cache/codebax-accuracy.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundle } from "../mobile-reader/bundle.mjs";
import { buildReport, measureSubject, POLICIES, posKey, sanitize, stableStringify } from "./compare.mjs";
import { SUBJECTS } from "./subjects.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] !== undefined) return process.argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const python = path.resolve(arg("python"));
const work = path.resolve(arg("work"));
const outDir = path.resolve(arg("out"));
const cache = path.resolve(arg("cache", path.join(os.homedir(), ".cache", "codebax-accuracy")));
fs.mkdirSync(work, { recursive: true });
fs.mkdirSync(outDir, { recursive: true });

// ---- 1. real indexer
const dataDir = path.join(work, "data");
if (!process.argv.includes("--reuse-data"))
  execFileSync(process.execPath, [path.join(root, "tools", "mobile-reader", "build.mjs"), dataDir], {
    env: {
      ...process.env,
      CBX_SETS_MODULE: path.join(here, "subjects.mjs"),
      CBX_CACHE_DIR: cache,
      CBX_DATA_ONLY: "1",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });

// ---- extension readers (the real decoders and panel state rule)
const extFile = path.join(work, "ext.mjs");
await bundle(path.join(here, "extEntry.mjs"), extFile, { format: "es", node: true });
const E = await import(pathToFileURL(extFile).href);

const b64 = (s) => Uint8Array.from(Buffer.from(s, "base64"));

function readDefs(data) {
  const defs = {};
  for (const file of Object.keys(data.defs)) {
    const d = E.decodeShard(b64(data.defs[file]), file);
    if (!d.ok) throw new Error(`def shard ${file} does not decode: ${d.reason}`);
    const s = d.shard;
    for (let i = 0; i < s.flags.length; i++) {
      const flag = s.flags[i];
      const key = posKey(file, s.occ[3 * i], s.occ[3 * i + 1]);
      defs[key] =
        (flag & 1) !== 0
          ? ["abstain"]
          : (flag & 2) !== 0
            ? ["external"]
            : ["definition", s.paths[s.targets[3 * i]], s.targets[3 * i + 1], s.targets[3 * i + 2]];
    }
  }
  return defs;
}

function usagesFor(data, symbols) {
  const shards = new Map();
  const shardOf = (file) => {
    if (!shards.has(file)) {
      const d = data.refs[file] === undefined ? null : E.decodeRefShard(b64(data.refs[file]), file);
      if (d !== null && !d.ok) throw new Error(`ref shard ${file} does not decode: ${d.reason}`);
      shards.set(file, d === null ? null : d.shard);
    }
    return shards.get(file);
  };
  const usages = {};
  for (const [id, sym] of Object.entries(symbols)) {
    // Ask at the first binding site; a later site of the same variable is tried only when the first has no symbol entry.
    const candidates = [[sym.line, sym.start], ...sym.sites.filter(([l, c]) => !(l === sym.line && c === sym.start))];
    const shard = shardOf(sym.path);
    let hit = null;
    if (shard !== null) {
      for (const [line, start] of candidates) {
        hit = E.usagesOf(shard, line, start);
        if (hit !== null) break;
      }
    }
    if (hit === null) continue; // no entry: the lib reports it as `unknown`
    const rowCount = hit.rows.length / 4;
    const state = E.usagesState(data.coverage.refs, { shard: true, symbol: { rowCount, partial: hit.partial } });
    const rows = [];
    for (let i = 0; i < rowCount; i++) {
      rows.push([shard.paths[hit.rows[4 * i]], hit.rows[4 * i + 1], hit.rows[4 * i + 2], hit.rows[4 * i + 3]]);
    }
    usages[id] = { state, rows };
  }
  return usages;
}

// ---- 2-4. per subject
const results = [];
const subjectsMeta = [];
let tool = null;
for (const subj of SUBJECTS) {
  const data = JSON.parse(fs.readFileSync(path.join(dataDir, subj.dataFile), "utf8"));
  const snap = path.join(work, "snapshot", subj.id);
  fs.rmSync(snap, { recursive: true, force: true });
  for (const [p, text] of Object.entries(data.files)) {
    const f = path.join(snap, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
  const gtFile = path.join(work, `gt-${subj.id}.json`);
  execFileSync(python, ["-I", path.join(here, "ground_truth.py"), "--root", snap, "--out", gtFile], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  const gt = JSON.parse(fs.readFileSync(gtFile, "utf8"));
  tool = gt.tool;
  if (data.files[subj.subjectFile] === undefined)
    throw new Error(`${subj.id}: ${subj.subjectFile} is not in the snapshot`);
  const ext = { defs: readDefs(data), usages: usagesFor(data, gt.symbols) };
  const refs = data.coverage.refs;
  const labels = {};
  for (const o of gt.occurrences) if (o.path === subj.subjectFile) labels[o.label] = (labels[o.label] ?? 0) + 1;
  subjectsMeta.push({
    id: subj.id,
    repo: subj.repo,
    tag: subj.tag,
    revision: subj.revision,
    subjectFile: subj.subjectFile,
    subjectLines: data.files[subj.subjectFile].split("\n").length,
    shape: subj.shape,
    snapshot: {
      pyFilesIndexed: data.coverage.index.files.indexed,
      occurrences: data.coverage.index.occurrences,
      refCoverage: refs,
      // usagesState can only return `usages` or `none` (a complete claim) when neither counter is non-zero
      completeClaimPossible: refs.omitted === undefined && refs.abstained === 0 && refs.multi === 0,
    },
    groundTruth: {
      occurrencesInSnapshot: gt.occurrences.length,
      symbolsInSnapshot: Object.keys(gt.symbols).length,
      labelsInSubjectFile: labels,
      jediErrors: gt.stats.jedi_errors,
    },
  });
  for (const policy of POLICIES)
    results.push(measureSubject({ subject: { id: subj.id, file: subj.subjectFile }, gt, ext, policy }));
}

const report = buildReport({
  meta: {
    ticket: "CIB-45",
    label: "EXPERIMENTAL / LOCAL measurement, not a gate, not a support claim",
    engine: {
      id: "pyright-codebax",
      pyright: JSON.parse(fs.readFileSync(path.join(root, "apps", "extension", "py-engine.lock.json"), "utf8")).pyright
        .version,
    },
    groundTruthTool: tool,
    policies: {
      agreed: "ground truth = occurrences on which Jedi and the AST resolver name the same symbol",
      "agreed+single": "agreed, plus occurrences only Jedi resolves (the AST resolver abstains)",
    },
    subjects: subjectsMeta,
  },
  results,
});
const text = sanitize(stableStringify(report), { home: os.homedir() });
fs.writeFileSync(path.join(outDir, "report.json"), text);
console.log(`wrote ${path.join(outDir, "report.json")} (${text.length} bytes)`);
