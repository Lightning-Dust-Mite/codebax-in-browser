// Browser reader. Data is static (data.json next to this script); no other request is made. Definition and usages come from the
// REAL RefWing shard decoders (CBXS lookup, CBXR usagesOf) over shards the real indexer wrote at build time.
import { decodeShard, lookup } from "../../apps/extension/src/defShard.ts";
import { decodeRefShard, usagesOf } from "../../apps/extension/src/refShard.ts";
import {
  acceptResult,
  EXPERIMENTAL_NOTICE,
  NavStack,
  orderUsages,
  pickSet,
  segmentLine,
  setHref,
  usagesLabel,
} from "./logic.mjs";

const $ = (id) => document.getElementById(id);
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const sets = JSON.parse(document.querySelector('meta[name="refwing-sets"]').content); // pinned at build: id, repo, full revision, data file
const set = pickSet(location.search, sets);
const shown = set.revision; // the revision this page displays; every answer must carry the same one
const experimental = set.language === "python";
const nav = new NavStack();
const defs = new Map();
const refs = new Map();
let data;
let current = null; // { file, line, start }: the tapped token, or null

const textLines = new Map();
const linesOf = (file) => textLines.get(file) ?? textLines.set(file, data.files[file].split("\n")).get(file);

function defShard(file) {
  if (!defs.has(file)) {
    const d = data.defs[file] === undefined ? null : decodeShard(bytes(data.defs[file]), file);
    defs.set(file, d?.ok ? d.shard : null);
  }
  return defs.get(file);
}
function refShard(file) {
  if (!refs.has(file)) {
    const d = data.refs[file] === undefined ? null : decodeRefShard(bytes(data.refs[file]), file);
    refs.set(file, d?.ok ? d.shard : null);
  }
  return refs.get(file);
}

// The two queries. Every answer carries the revision the index was built for; the caller must accept it before showing it.
const definitionAt = (file, line, col) => {
  const s = defShard(file);
  return { revision: data.revision, hit: s === null ? null : lookup(s, line, col) };
};
const usagesFor = (file, line, start) => {
  const s = refShard(file);
  const u = s === null ? null : usagesOf(s, line, start);
  return {
    revision: data.revision,
    rows: u?.rows ?? new Uint32Array(0),
    paths: s?.paths ?? [],
    partial: u?.partial ?? false,
    known: u !== null,
  };
};

function refuse(message) {
  const el = $("status");
  el.textContent = message;
  el.hidden = false;
  el.dataset.state = "refused";
  $("sheet").hidden = true;
}

function showFile(file) {
  $("file").value = file;
  $("code").dataset.file = file;
  const shard = defShard(file);
  const occ = [];
  if (shard !== null) for (let i = 0; i < shard.flags.length; i++) occ.push(shard.occ[3 * i + 1], shard.occ[3 * i + 2]);
  const frag = document.createDocumentFragment();
  linesOf(file).forEach((text, i) => {
    const ln = document.createElement("div");
    ln.className = "ln";
    ln.id = `L${i + 1}`;
    const no = document.createElement("span");
    no.className = "no";
    no.textContent = String(i + 1);
    const code = document.createElement("span");
    code.className = "src";
    const occsOfLine = [];
    if (shard !== null) {
      for (let k = 0; k < shard.flags.length; k++)
        if (shard.occ[3 * k] === i + 1) occsOfLine.push(shard.occ[3 * k + 1], shard.occ[3 * k + 2]);
    }
    for (const seg of segmentLine(text, occsOfLine)) {
      if (seg.start === undefined) code.append(seg.text);
      else {
        const t = document.createElement("span");
        t.className = "tok";
        t.dataset.line = String(i + 1);
        t.dataset.start = String(seg.start);
        t.textContent = seg.text;
        code.append(t);
      }
    }
    ln.append(no, code);
    frag.append(ln);
  });
  $("code").replaceChildren(frag);
  $("back").disabled = nav.depth === 0;
}

function mark(line, start) {
  for (const el of document.querySelectorAll(".target,.sel")) el.classList.remove("target", "sel");
  $(`L${line}`)?.classList.add("target");
  document.querySelector(`.tok[data-line="${line}"][data-start="${start}"]`)?.classList.add("sel");
}

function goTo(file, line, start) {
  nav.push({ file: $("code").dataset.file, scrollTop: window.scrollY, ...current });
  showFile(file);
  mark(line, start);
  $(`L${line}`)?.scrollIntoView({ block: "center" });
  $("sheet").hidden = true;
  $("back").disabled = false;
}

function back() {
  const s = nav.pop();
  if (s === null) return;
  showFile(s.file);
  if (s.line !== undefined) mark(s.line, s.start);
  window.scrollTo(0, s.scrollTop);
  $("sheet").hidden = true;
  $("back").disabled = nav.depth === 0;
}

function button(label, onClick, id) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  if (id) b.id = id;
  b.addEventListener("click", onClick);
  return b;
}

function openSheet(tok) {
  const file = $("code").dataset.file;
  const line = Number(tok.dataset.line);
  const start = Number(tok.dataset.start);
  current = { file, line, start };
  $("status").hidden = true;
  const res = definitionAt(file, line, start);
  const ok = acceptResult(shown, res);
  if (!ok.ok) return refuse(ok.message);
  mark(line, start);
  const sheet = $("sheet");
  sheet.replaceChildren();
  const title = document.createElement("div");
  title.id = "sheet-title";
  title.textContent = tok.textContent;
  sheet.append(title);
  const hit = res.hit;
  const note = (t) => {
    const p = document.createElement("p");
    p.id = "sheet-note";
    p.textContent = t;
    sheet.append(p);
  };
  if (hit === null || hit.kind === "abstain") note("No verified answer for this token.");
  else if (hit.kind === "external") note("Defined in a library outside this repository.");
  else {
    const where = `${hit.path}:${hit.line}`;
    const self = hit.path === file && hit.line === line && hit.start === start;
    const u = usagesFor(hit.path, hit.line, hit.start);
    const okU = acceptResult(shown, u);
    if (!okU.ok) return refuse(okU.message);
    note(`${self ? "Declaration" : "Definition"}: ${where}`);
    if (!self) sheet.append(button("Go to definition", () => goTo(hit.path, hit.line, hit.start), "go-def"));
    const list = orderUsages(u.rows, u.paths, file);
    const label = usagesLabel(list.length, { known: u.known, partial: u.partial, experimental });
    sheet.append(button(label, () => showUsages(list), "show-usages"));
  }
  if (experimental) {
    const exp = document.createElement("p");
    exp.id = "sheet-experimental";
    exp.textContent = "Experimental: may be incomplete.";
    sheet.append(exp);
  }
  sheet.hidden = false;
}

function showUsages(list) {
  const box = document.createElement("div");
  box.id = "usages";
  for (const u of list) {
    const row = button(`${u.path}:${u.line}  ${(linesOf(u.path)[u.line - 1] ?? "").trim()}`, () =>
      goTo(u.path, u.line, u.start),
    );
    row.className = "usage";
    box.append(row);
  }
  $("usages")?.remove();
  $("sheet").append(box);
}

async function main() {
  $("set").replaceChildren(
    ...sets.map((s) =>
      Object.assign(document.createElement("option"), { value: s.id, textContent: s.label, selected: s === set }),
    ),
  );
  $("set").addEventListener("change", () => {
    location.href = setHref(location.pathname, sets.find((s) => s.id === $("set").value) ?? sets[0], sets);
  });
  if (experimental) {
    $("notice").textContent = EXPERIMENTAL_NOTICE;
    $("notice").hidden = false;
  }
  data = await (await fetch(set.dataFile, { cache: "no-store" })).json();
  const files = Object.keys(data.files);
  $("repo").textContent = `${data.repo} @ ${shown.slice(0, 12)}`;
  $("file").replaceChildren(
    ...files.map((f) => Object.assign(document.createElement("option"), { value: f, textContent: f })),
  );
  $("file").addEventListener("change", () => {
    nav.push({ file: $("code").dataset.file, scrollTop: window.scrollY });
    showFile($("file").value);
    $("sheet").hidden = true;
  });
  $("back").addEventListener("click", back);
  $("code").addEventListener("click", (e) => {
    const tok = e.target.closest?.(".tok");
    if (tok === null || tok === undefined) return $("sheet").setAttribute("hidden", "");
    if (!window.getSelection()?.isCollapsed) return; // a text selection is never turned into a tap
    openSheet(tok);
  });
  showFile(files.find((f) => f.startsWith("src/") && !f.endsWith("__init__.py")) ?? files[0]);
  const whole = acceptResult(shown, { revision: data.revision });
  if (!whole.ok) refuse(whole.message);
  else if (data.repo !== set.repo) refuse(`Refused: data is for ${data.repo}, this view shows ${set.repo}.`);
  document.body.dataset.ready = "1";
}
main().catch((e) => refuse(`Could not load the index: ${e.message}`));
