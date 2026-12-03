// Illustrative prototype of the CIB-69/70/71 mobile navigation UX.
// SYNTHETIC data, SIMULATED latency, no network, no storage, no measurements.
// It models the interaction spec (docs/discovery/mobile/ux-spec.md); it is not
// an implementation and proves nothing about real browsers. See ../README.md.

import {
  classify,
  type Classification,
  FILES,
  fileByPath,
  type Loc,
  SYMBOLS,
  sameLocation,
  tokenizeLine,
  usagesOf,
} from "./data.js";

type Detent = "peek" | "half" | "full";
type Status = "loading" | "resolved" | "unresolved" | "external" | "unavailable" | "cancelled";

interface Tapped {
  name: string;
  loc: Loc;
  cls: Classification;
  isDecl: boolean;
}

type UsagesView = { kind: "usages"; tapped: Tapped; home: string; shown: number };
type View =
  | { kind: "actions"; tapped: Tapped }
  | UsagesView
  | { kind: "peek"; tapped: Tapped }
  | { kind: "signature"; tapped: Tapped };

interface SelRange {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  lineText: string;
}

interface SheetSnap {
  view: UsagesView;
  detent: Detent;
  listScroll: number;
  expanded: string[];
}

interface Position {
  file: string;
  anchorLine: number;
  anchorOffset: number;
  scrollLeft: number;
  origin: Loc | null;
  selection: SelRange | null;
  sheet: SheetSnap | null;
}

interface Pending {
  ac: AbortController;
  timers: number[];
  primary: boolean;
}

const PAGE = 20;
const TAP_MAX_MS = 350;
const TAP_SLOP_PX = 8;
const HOVER_MS = 400;
const LOAD_NOTE_MS = 400;
const LOAD_LIMIT_MS = 8000;
const HISTORY_MAX = 20;
const INTERACTIVE = 'a,button,summary,input,textarea,select,[role="button"],[role="link"],[tabindex],[contenteditable]';

function byId<T extends HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) {
    throw new Error(`missing #${id}`);
  }
  return e as T;
}

function mk<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
  attrs?: Record<string, string>,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) {
    e.className = cls;
  }
  if (text !== undefined) {
    e.textContent = text;
  }
  for (const [k, v] of Object.entries(attrs ?? {})) {
    e.setAttribute(k, v);
  }
  return e;
}

const codeEl = byId<HTMLDivElement>("code");
const wrapEl = byId<HTMLDivElement>("codewrap");
const hlEl = byId<HTMLDivElement>("hl");
const sheetEl = byId<HTMLElement>("sheet");
const titleEl = byId<HTMLElement>("sheet-title");
const bannerEl = byId<HTMLElement>("sheet-banner");
const bodyEl = byId<HTMLDivElement>("sheet-body");
const handleEl = byId<HTMLElement>("sheet-handle");
const sBack = byId<HTMLButtonElement>("sheet-back");
const sExpand = byId<HTMLButtonElement>("sheet-expand");
const sCollapse = byId<HTMLButtonElement>("sheet-collapse");
const sClose = byId<HTMLButtonElement>("sheet-close");
const toggleEl = byId<HTMLButtonElement>("nav-toggle");
const tipEl = byId<HTMLElement>("tip");
const liveEl = byId<HTMLElement>("live");
const histBack = byId<HTMLButtonElement>("hist-back");
const histFwd = byId<HTMLButtonElement>("hist-fwd");
const fileSelect = byId<HTMLSelectElement>("file-select");
const latencySelect = byId<HTMLSelectElement>("latency");

const mqLandscape = window.matchMedia("(max-height: 499px)");
const mqWide = window.matchMedia("(min-width: 1024px)");
const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");

const S = {
  file: "sample/ledger.ts",
  navigate: false,
  latency: 600,
  sheetOpen: false,
  detent: "half" as Detent,
  view: null as View | null,
  status: "loading" as Status,
  showProgress: false,
  moreNote: "" as "" | "unavailable" | "cancelled",
  pending: null as Pending | null,
  returnFocus: null as HTMLElement | null,
  active: null as Loc | null,
  expanded: new Set<string>(),
  ctx: new Set<string>(),
  ctxBusy: false,
  ctxAc: null as AbortController | null,
  back: [] as Position[],
  fwd: [] as Position[],
};

let lastRetry: (() => void) | null = null;

/* ---------- utilities ---------- */

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let id = 0;
    const abort = (): void => {
      window.clearTimeout(id);
      reject(new DOMException("aborted", "AbortError"));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    if (Number.isFinite(ms)) {
      id = window.setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, ms);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

function announce(text: string): void {
  liveEl.textContent = text;
}

function where(l: Loc): string {
  return `${l.file}:${l.line}`;
}

function lineEl(line: number): HTMLElement | null {
  return codeEl.querySelector<HTMLElement>(`.line[data-line="${line}"]`);
}

function tokEl(loc: Loc): HTMLElement | null {
  return lineEl(loc.line)?.querySelector<HTMLElement>(`.tok[data-start="${loc.start}"]`) ?? null;
}

/* ---------- code view ---------- */

function renderFile(path: string): void {
  S.file = path;
  fileSelect.value = path;
  codeEl.replaceChildren();
  wrapEl.scrollLeft = 0;
  fileByPath(path).lines.forEach((text, i) => {
    const line = mk("div", "line");
    line.dataset.line = String(i + 1);
    line.append(mk("span", "ln", String(i + 1), { "aria-hidden": "true" }));
    const src = mk("span", "src");
    for (const seg of tokenizeLine(text)) {
      if (seg.cls === "id") {
        const t = mk("span", "tok", seg.text);
        t.dataset.start = String(seg.start);
        t.dataset.name = seg.text;
        src.append(t);
      } else if (seg.cls === "cmt" && seg.text.includes("[[docs]]")) {
        const [a = "", b = ""] = seg.text.split("[[docs]]");
        const c = mk("span", "cmt", a);
        // A real link whose text is token-shaped: tapping it must never open the sheet (spec IX-6).
        const link = mk("a", "", "", { href: "#sample-docs" });
        link.append(mk("span", "tok", "docs"));
        c.append(link, document.createTextNode(b));
        src.append(c);
      } else {
        src.append(mk("span", seg.cls === "plain" ? "" : seg.cls, seg.text));
      }
    }
    line.append(src);
    codeEl.append(line);
  });
  wrapEl.setAttribute("aria-label", `Synthetic sample code: ${path}`);
  hideHighlight();
}

function showHighlight(loc: Loc): void {
  const t = tokEl(loc);
  if (!t) {
    hideHighlight();
    return;
  }
  const r = t.getBoundingClientRect();
  const w = wrapEl.getBoundingClientRect();
  hlEl.hidden = false;
  hlEl.style.left = `${r.left - w.left + wrapEl.scrollLeft - 2}px`;
  hlEl.style.top = `${r.top - w.top + wrapEl.scrollTop - 2}px`;
  hlEl.style.width = `${r.width + 4}px`;
  hlEl.style.height = `${r.height + 4}px`;
}

function hideHighlight(): void {
  hlEl.hidden = true;
}

let flashTimer = 0;
function flash(loc: Loc): void {
  showHighlight(loc);
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    if (S.sheetOpen && S.active) {
      showHighlight(S.active);
    } else {
      hideHighlight();
    }
  }, 600);
}

function scrollToLoc(loc: Loc): void {
  const l = lineEl(loc.line);
  if (!l) {
    return;
  }
  const top = l.getBoundingClientRect().top + window.scrollY - window.innerHeight / 3;
  window.scrollTo({ top: Math.max(0, top), behavior: mqReduce.matches ? "auto" : "smooth" });
  tokEl(loc)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "auto" });
}

/* ---------- position capture and restore (spec 4.1, 4.3) ---------- */

function toLineCol(node: Node, offset: number): { line: number; col: number } | null {
  const host = node instanceof Element ? node : node.parentElement;
  const src = host?.closest<HTMLElement>(".src");
  const line = src?.parentElement?.dataset.line;
  if (!src || !line) {
    return null;
  }
  const r = document.createRange();
  r.setStart(src, 0);
  r.setEnd(node, offset);
  return { line: Number(line), col: r.toString().length };
}

function captureSelection(): SelRange | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return null;
  }
  const r = sel.getRangeAt(0);
  const a = toLineCol(r.startContainer, r.startOffset);
  const b = toLineCol(r.endContainer, r.endOffset);
  if (!a || !b) {
    return null;
  }
  return {
    startLine: a.line,
    startCol: a.col,
    endLine: b.line,
    endCol: b.col,
    lineText: fileByPath(S.file).lines[a.line - 1] ?? "",
  };
}

function nodeAt(line: number, col: number): { node: Node; offset: number } | null {
  const src = lineEl(line)?.querySelector(".src");
  if (!src) {
    return null;
  }
  const walker = document.createTreeWalker(src, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = n.textContent?.length ?? 0;
    if (col <= seen + len) {
      return { node: n, offset: col - seen };
    }
    seen += len;
  }
  return null;
}

function restoreSelection(s: SelRange): void {
  if (fileByPath(S.file).lines[s.startLine - 1] !== s.lineText) {
    return; // the line changed: skip, never guess (spec NV-2.4)
  }
  const a = nodeAt(s.startLine, s.startCol);
  const b = nodeAt(s.endLine, s.endCol);
  if (a && b) {
    window.getSelection()?.setBaseAndExtent(a.node, a.offset, b.node, b.offset);
  }
}

function capture(): Position {
  let anchorLine = 1;
  let anchorOffset = 0;
  for (const l of codeEl.querySelectorAll<HTMLElement>(".line")) {
    const r = l.getBoundingClientRect();
    if (r.bottom > 0) {
      anchorLine = Number(l.dataset.line);
      anchorOffset = -r.top;
      break;
    }
  }
  const v = S.view;
  const sheet: SheetSnap | null =
    S.sheetOpen && v?.kind === "usages"
      ? { view: { ...v }, detent: S.detent, listScroll: bodyEl.scrollTop, expanded: [...S.expanded] }
      : null;
  return {
    file: S.file,
    anchorLine,
    anchorOffset,
    scrollLeft: wrapEl.scrollLeft,
    origin: S.active,
    selection: captureSelection(),
    sheet,
  };
}

function restore(p: Position): void {
  if (p.file !== S.file) {
    renderFile(p.file);
  }
  const l = lineEl(p.anchorLine);
  if (l) {
    window.scrollBy({ top: l.getBoundingClientRect().top + p.anchorOffset, behavior: "instant" });
  }
  wrapEl.scrollLeft = p.scrollLeft;
  if (p.origin) {
    // Semantic anchor wins over pixels: reveal the origin token's column, then outline it (spec NV-2.3, 4.5).
    tokEl(p.origin)?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }
  if (p.selection) {
    restoreSelection(p.selection);
  }
  if (p.sheet) {
    S.active = p.origin;
    S.view = p.sheet.view;
    S.status = "resolved";
    S.expanded = new Set(p.sheet.expanded);
    cancelPending();
    openSheet(p.sheet.detent);
    renderSheet();
    bodyEl.scrollTop = p.sheet.listScroll;
    fetchVisibleContexts();
  } else if (S.sheetOpen) {
    closeSheet(false);
  }
  if (p.origin) {
    flash(p.origin);
  }
  announce(`Restored position ${p.file}, line ${p.anchorLine}`);
}

/* ---------- history (spec 4.1, 4.2; Forward is a prototype addition) ---------- */

function syncHistoryButtons(): void {
  histBack.disabled = S.back.length === 0;
  histFwd.disabled = S.fwd.length === 0;
  sBack.hidden = !S.sheetOpen || S.back.length === 0;
}

function jumpTo(target: Loc, closeFirst: boolean): void {
  S.back.push(capture()); // recorded at the moment the jump leaves the current position
  if (S.back.length > HISTORY_MAX) {
    S.back.shift();
  }
  S.fwd = [];
  if (closeFirst) {
    closeSheet(true);
  }
  if (target.file !== S.file) {
    renderFile(target.file);
  }
  scrollToLoc(target);
  flash(target);
  announce(`Moved to ${where(target)}`);
  syncHistoryButtons();
}

function goBack(): void {
  const p = S.back.pop();
  if (p) {
    S.fwd.push(capture());
    restore(p);
    syncHistoryButtons();
  }
}

function goForward(): void {
  const p = S.fwd.pop();
  if (p) {
    S.back.push(capture());
    restore(p);
    syncHistoryButtons();
  }
}

/* ---------- simulated lookups with progress and cancel (spec 3.2) ---------- */

function clearTimers(p: Pending): void {
  for (const t of p.timers) {
    window.clearTimeout(t);
  }
  p.timers = [];
}

function startLookup(ms: number, primary: boolean, onDone: () => void): void {
  cancelPending();
  const p: Pending = { ac: new AbortController(), timers: [], primary };
  S.pending = p;
  S.showProgress = false;
  S.moreNote = "";
  if (primary) {
    S.status = "loading";
  }
  // Timers exist only while a request is in flight and are cleared on reply, cancel or close.
  p.timers.push(
    window.setTimeout(() => {
      if (S.pending === p) {
        S.showProgress = true;
        renderSheet();
      }
    }, LOAD_NOTE_MS),
    window.setTimeout(() => {
      if (S.pending === p) {
        endPending("unavailable");
      }
    }, LOAD_LIMIT_MS),
  );
  delay(ms, p.ac.signal).then(
    () => {
      if (S.pending === p) {
        clearTimers(p);
        S.pending = null;
        S.showProgress = false;
        onDone();
      }
    },
    () => undefined,
  );
  renderSheet();
}

function cancelPending(): void {
  const p = S.pending;
  if (p) {
    p.ac.abort();
    clearTimers(p);
    S.pending = null;
  }
}

function endPending(state: "unavailable" | "cancelled"): void {
  const p = S.pending;
  if (!p) {
    return;
  }
  cancelPending();
  S.showProgress = false;
  if (p.primary) {
    S.status = state;
  } else {
    S.moreNote = state;
  }
  announce(state === "cancelled" ? "Cancelled" : "Navigation isn't available");
  renderSheet();
}

function latencyOf(factor: number): number {
  return S.latency * factor;
}

/* ---------- sheet ---------- */

function allowedDetents(): Detent[] {
  if (mqLandscape.matches) {
    return ["peek", "half"];
  }
  return mqWide.matches ? ["half", "full"] : ["peek", "half", "full"];
}

function setDetent(d: Detent): void {
  const allowed = allowedDetents();
  const next = allowed.includes(d) ? d : allowed.includes("half") ? "half" : (allowed[0] ?? "half");
  S.detent = next;
  sheetEl.dataset.detent = next;
  document.body.dataset.sheet = S.sheetOpen ? next : "";
  sheetEl.setAttribute("aria-modal", String(next === "full" && !mqLandscape.matches));
  const i = allowed.indexOf(next);
  sExpand.hidden = i >= allowed.length - 1;
  sCollapse.hidden = i <= 0;
  window.requestAnimationFrame(() => {
    fetchVisibleContexts();
    if (S.active && S.sheetOpen) {
      showHighlight(S.active);
    }
  });
}

function onViewportChange(): void {
  setDetent(S.detent); // orientation or window change: keep the logical detent, re-evaluate the layout
}

function openSheet(d: Detent): void {
  if (!S.sheetOpen) {
    S.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    S.sheetOpen = true;
    sheetEl.hidden = false;
    window.visualViewport?.addEventListener("resize", onViewportChange);
    window.addEventListener("resize", onViewportChange);
    bodyEl.addEventListener("scroll", fetchVisibleContexts, { passive: true });
    titleEl.focus({ preventScroll: true });
  }
  setDetent(d);
  syncHistoryButtons();
}

function closeSheet(restoreFocus: boolean): void {
  cancelPending();
  S.ctxAc?.abort();
  S.ctxBusy = false;
  S.sheetOpen = false;
  sheetEl.hidden = true;
  document.body.dataset.sheet = "";
  window.visualViewport?.removeEventListener("resize", onViewportChange);
  window.removeEventListener("resize", onViewportChange);
  bodyEl.removeEventListener("scroll", fetchVisibleContexts);
  hideHighlight();
  S.active = null;
  S.view = null;
  tip(null);
  if (restoreFocus) {
    const r = S.returnFocus;
    (r?.isConnected && r !== document.body ? r : toggleEl).focus({ preventScroll: true });
  }
  S.returnFocus = null;
  syncHistoryButtons();
}

function bannerText(): { icon: string; text: string } | null {
  const v = S.view;
  const name = v?.tapped.name ?? "";
  switch (S.status) {
    case "loading":
      return S.showProgress ? { icon: "◌", text: `Looking up ${name}...` } : null;
    case "resolved":
      return v?.kind === "usages"
        ? { icon: "✓", text: "References found in this snapshot" }
        : { icon: "✓", text: "Resolved in this snapshot" };
    case "unresolved":
      return { icon: "?", text: `Can't resolve ${name}. Not an indexed symbol in this synthetic sample.` };
    case "external":
      return { icon: "↗", text: `${name} is an external symbol (not defined in this snapshot).` };
    case "unavailable":
      return { icon: "⚠", text: "Navigation isn't available (simulated: no reply within 8 s)." };
    default:
      return { icon: "■", text: "Cancelled." };
  }
}

function actionRow(label: string, detail: string, fk: string, onClick: () => void, desc?: string): HTMLLIElement {
  const li = mk("li");
  const b = mk("button", "act", label, { type: "button" });
  b.dataset.fk = fk;
  b.append(mk("small", "", detail));
  if (desc) {
    b.setAttribute("aria-describedby", desc);
  }
  b.addEventListener("click", onClick);
  li.append(b);
  return li;
}

function skeleton(): HTMLElement {
  const wrap = mk("div");
  const sk = mk("div", "skeleton", "", { "aria-hidden": "true" });
  sk.append(mk("i"), mk("i"), mk("i"));
  wrap.append(sk);
  const row = mk("div", "progress-row");
  if (S.showProgress) {
    row.append(mk("progress", "", "", { "aria-label": "Simulated lookup in progress" }));
    if (mqReduce.matches) {
      row.append(mk("span", "", "Looking up..."));
    }
  }
  const cancel = mk("button", "btn", "Cancel", { type: "button" });
  cancel.dataset.fk = "cancel";
  cancel.addEventListener("click", () => endPending("cancelled"));
  row.append(cancel);
  wrap.append(row);
  return wrap;
}

function retryRow(): HTMLElement {
  const row = mk("div", "progress-row");
  const retry = mk("button", "btn", "Try again", { type: "button" });
  retry.dataset.fk = "retry";
  retry.addEventListener("click", () => lastRetry?.());
  row.append(retry);
  return row;
}

function titleText(v: View): string {
  const kind = SYMBOLS.get(v.tapped.name)?.kind;
  const suffix = kind ? ` (${kind})` : "";
  switch (v.kind) {
    case "usages":
      return `Usages of ${v.tapped.name}`;
    case "peek":
      return `Peek: ${v.tapped.name}${suffix}`;
    case "signature":
      return `Signature: ${v.tapped.name}${suffix}`;
    default:
      return `${v.tapped.name}${suffix}`;
  }
}

function renderSheet(): void {
  const v = S.view;
  if (!v || !S.sheetOpen) {
    return;
  }
  const focusKey = bodyEl.contains(document.activeElement)
    ? (document.activeElement as HTMLElement | null)?.dataset.fk
    : undefined;
  titleEl.textContent = titleText(v);
  const b = bannerText();
  bannerEl.hidden = b === null;
  bannerEl.dataset.state = S.status;
  bannerEl.textContent = b ? `${b.icon} ${b.text}` : "";
  const body = document.createDocumentFragment();
  if (S.status === "loading" && S.pending?.primary) {
    body.append(skeleton());
  } else if (S.status === "unavailable" || S.status === "cancelled") {
    body.append(retryRow());
  } else if (S.status === "unresolved" || S.status === "external") {
    body.append(mk("p", "summary", "No actions are offered for this token."));
  } else if (v.kind === "actions") {
    body.append(actionsList(v.tapped));
  } else if (v.kind === "usages") {
    body.append(usagesView(v));
  } else if (v.kind === "peek") {
    body.append(peekView(v.tapped));
  } else {
    body.append(signatureView(v.tapped));
  }
  bodyEl.replaceChildren(body);
  if (focusKey) {
    bodyEl.querySelector<HTMLElement>(`[data-fk="${focusKey}"]`)?.focus({ preventScroll: true });
  }
  syncHistoryButtons();
  window.requestAnimationFrame(fetchVisibleContexts);
}

function actionsList(t: Tapped): HTMLElement {
  const sym = SYMBOLS.get(t.name);
  const ul = mk("ul", "actions");
  if (!sym) {
    return ul;
  }
  // Rows that cannot apply are omitted, not greyed (spec 1.3).
  if (!t.isDecl) {
    ul.append(actionRow("Go to Definition", where(sym.decl), "def", () => jumpTo(sym.decl, true)));
  }
  ul.append(actionRow("Find Usages", "References found in this snapshot", "usages", () => openUsages(t), "fu-desc"));
  if (!t.isDecl) {
    ul.append(actionRow("Peek Definition", "Look without leaving", "peek", () => openPeek(t)));
  }
  ul.append(actionRow("Signature", "As the index stored it", "sig", () => openSignature(t)));
  return ul;
}

function signatureView(t: Tapped): HTMLElement {
  const wrap = mk("div");
  wrap.append(mk("pre", "sig", SYMBOLS.get(t.name)?.signature ?? ""));
  wrap.append(mk("p", "summary", "Stored signature text only. No type inference."));
  return wrap;
}

function peekView(t: Tapped): HTMLElement {
  const sym = SYMBOLS.get(t.name);
  const wrap = mk("div");
  if (!sym) {
    return wrap;
  }
  const lines = fileByPath(sym.decl.file).lines.slice(sym.decl.line - 1, sym.decl.line - 1 + 12);
  const box = mk("div", "peek", "", { role: "group", "aria-label": `Definition of ${t.name}` });
  lines.forEach((text, i) => {
    box.append(mk("span", "pl", `${String(sym.decl.line + i).padStart(3, " ")}  ${text}`));
  });
  wrap.append(box);
  const open = mk("button", "btn", "Go to Definition", { type: "button" });
  open.dataset.fk = "open-def";
  open.addEventListener("click", () => jumpTo(sym.decl, true));
  wrap.append(open);
  return wrap;
}

/* ---------- usages: grouped, paginated, on-demand line context (spec 3.3) ---------- */

function ctxKey(l: Loc): string {
  return `${l.file}:${l.line}:${l.start}`;
}

function contextNode(l: Loc): HTMLElement {
  const text = fileByPath(l.file).lines[l.line - 1] ?? "";
  const from = Math.max(0, l.start - 60);
  const to = Math.min(text.length, l.end + 100);
  const span = mk("span", "ctx");
  span.append(
    document.createTextNode((from > 0 ? "..." : "") + text.slice(from, l.start)),
    mk("mark", "", text.slice(l.start, l.end)),
    document.createTextNode(text.slice(l.end, to) + (to < text.length ? "..." : "")),
  );
  return span;
}

function usageRow(loc: Loc): HTMLElement {
  const li = mk("li");
  const row = mk("button", "row", "", { type: "button" });
  row.dataset.fk = `r-${loc.file}-${loc.line}-${loc.start}`;
  row.dataset.file = loc.file;
  row.dataset.line = String(loc.line);
  row.dataset.start = String(loc.start);
  row.dataset.end = String(loc.end);
  row.append(mk("span", "loc", where(loc)));
  row.append(S.ctx.has(ctxKey(loc)) ? contextNode(loc) : mk("span", "ctx pending", "Loading line..."));
  row.addEventListener("click", () => {
    jumpTo(loc, false);
    if (!mqLandscape.matches && allowedDetents().includes("peek")) {
      setDetent("peek"); // keep the list one tap away while the target is visible
    }
  });
  li.append(row);
  return li;
}

function usagesView(v: UsagesView): HTMLElement {
  const all = usagesOf(v.tapped.name, v.home);
  const shown = all.slice(0, v.shown);
  const counts = new Map<string, number>();
  for (const u of all) {
    counts.set(u.file, (counts.get(u.file) ?? 0) + 1);
  }
  const groups = new Map<string, Loc[]>();
  for (const u of shown) {
    groups.set(u.file, [...(groups.get(u.file) ?? []), u]);
  }
  const wrap = mk("div");
  const done = v.shown >= all.length;
  wrap.append(mk("p", "summary", done ? `All ${all.length} usages shown.` : `${shown.length} shown, more available.`));
  let gi = 0;
  for (const [file, rows] of groups) {
    const gid = `grp-${gi++}`;
    const open = S.expanded.has(file);
    const sec = mk("section", "group");
    const h = mk("h3");
    h.style.margin = "0";
    const btn = mk("button", "group-btn", "", { type: "button", "aria-expanded": String(open), "aria-controls": gid });
    btn.dataset.fk = `g-${file}`;
    btn.append(mk("span", "", file), mk("span", "", `${counts.get(file) ?? 0} usages`));
    btn.addEventListener("click", () => {
      if (!S.expanded.delete(file)) {
        S.expanded.add(file);
      }
      renderSheet();
    });
    h.append(btn);
    const ul = mk("ul", "rows", "", { id: gid });
    ul.hidden = !open;
    for (const loc of rows) {
      ul.append(usageRow(loc));
    }
    sec.append(h, ul);
    wrap.append(sec);
  }
  if (!done) {
    if (S.pending && !S.pending.primary) {
      wrap.append(skeleton());
    } else {
      const more = mk("button", "btn", `Show ${PAGE} more`, { type: "button" });
      more.dataset.fk = "more";
      more.addEventListener("click", () => loadMore(v));
      wrap.append(more);
      if (S.moreNote) {
        const note = S.moreNote === "cancelled" ? "Cancelled. Nothing was added." : "Couldn't load more (simulated).";
        wrap.append(mk("p", "summary", note));
      }
    }
  }
  return wrap;
}

function fetchVisibleContexts(): void {
  const v = S.view;
  if (!S.sheetOpen || v?.kind !== "usages" || S.ctxBusy || S.pending) {
    return;
  }
  const area = bodyEl.getBoundingClientRect();
  const need = [...bodyEl.querySelectorAll<HTMLElement>(".row")].filter((r) => {
    const box = r.getBoundingClientRect();
    return (
      r.offsetParent !== null &&
      box.bottom > area.top &&
      box.top < area.bottom &&
      r.querySelector(".ctx.pending") !== null
    );
  });
  if (need.length === 0) {
    return;
  }
  // One batch in flight at a time, only for rows currently visible in the sheet (spec 3.3.4).
  S.ctxBusy = true;
  S.ctxAc = new AbortController();
  delay(latencyOf(0.6), S.ctxAc.signal).then(
    () => {
      S.ctxBusy = false;
      for (const r of need) {
        const loc: Loc = {
          file: r.dataset.file ?? "",
          line: Number(r.dataset.line),
          start: Number(r.dataset.start),
          end: Number(r.dataset.end),
        };
        S.ctx.add(ctxKey(loc));
        r.querySelector(".ctx")?.replaceWith(contextNode(loc));
      }
      fetchVisibleContexts();
    },
    () => {
      S.ctxBusy = false;
    },
  );
}

/* ---------- opening views ---------- */

function openUsages(t: Tapped): void {
  const v: UsagesView = { kind: "usages", tapped: t, home: S.file, shown: 0 };
  S.view = v;
  S.ctx = new Set();
  S.expanded = new Set();
  const files = [...new Set(usagesOf(t.name, v.home).map((u) => u.file))];
  files.forEach((f, i) => {
    if (files.length <= 5 || i === 0) {
      S.expanded.add(f); // more than 5 groups: only the first is expanded (spec 3.3.5)
    }
  });
  setDetent("half");
  const run = (): void =>
    startLookup(latencyOf(1), true, () => {
      v.shown = PAGE;
      S.status = "resolved";
      announce(`${PAGE} usages shown, more available`);
      renderSheet();
    });
  lastRetry = run;
  announce(`Looking up usages of ${t.name}`);
  run();
}

function loadMore(v: UsagesView): void {
  startLookup(latencyOf(0.8), false, () => {
    const first = usagesOf(v.tapped.name, v.home)[v.shown];
    v.shown += PAGE;
    renderSheet();
    if (first) {
      bodyEl.querySelector<HTMLElement>(`[data-fk="r-${first.file}-${first.line}-${first.start}"]`)?.focus();
    }
    announce(`${PAGE} more usages shown`);
  });
}

function openPeek(t: Tapped): void {
  S.view = { kind: "peek", tapped: t };
  const run = (): void =>
    startLookup(latencyOf(0.6), true, () => {
      S.status = "resolved";
      renderSheet();
      announce(`Peek of ${t.name}`);
    });
  lastRetry = run;
  run();
}

function openSignature(t: Tapped): void {
  S.view = { kind: "signature", tapped: t };
  S.status = "resolved";
  renderSheet();
  announce(`Signature of ${t.name}`);
}

function tappedFrom(t: HTMLElement): Tapped | null {
  const name = t.dataset.name;
  const start = Number(t.dataset.start);
  const line = Number(t.parentElement?.parentElement?.dataset.line);
  if (!name || Number.isNaN(start) || Number.isNaN(line)) {
    return null;
  }
  const loc: Loc = { file: S.file, line, start, end: start + name.length };
  const sym = SYMBOLS.get(name);
  return { name, loc, cls: classify(name), isDecl: sym ? sameLocation(sym.decl, loc) : false };
}

function openMenuFor(t: HTMLElement): void {
  const tapped = tappedFrom(t);
  if (!tapped) {
    return;
  }
  tip(null);
  S.active = tapped.loc;
  showHighlight(tapped.loc); // acknowledgement in the same frame as the activation (spec 1.4)
  S.view = { kind: "actions", tapped };
  openSheet(!mqLandscape.matches && allowedDetents().includes("peek") ? "peek" : "half");
  const run = (): void =>
    startLookup(latencyOf(0.5), true, () => {
      S.status = tapped.cls;
      if (tapped.cls === "resolved" && S.detent === "peek" && !mqLandscape.matches) {
        setDetent("half"); // prototype decision: the action list does not fit the peek detent
      }
      renderSheet();
      announce(
        tapped.cls === "resolved"
          ? `${tapped.name}: actions available`
          : tapped.cls === "external"
            ? "External symbol"
            : `Can't resolve ${tapped.name}. Not an indexed symbol in this sample`,
      );
    });
  lastRetry = run;
  announce(`Looking up ${tapped.name}`);
  run();
}

/* ---------- Navigate mode: deliberate token activation (spec 1.2, 1.4) ---------- */

let navAc: AbortController | null = null;

interface Candidate {
  id: number;
  x: number;
  y: number;
  t: number;
  tok: HTMLElement;
}

function insideInteractive(el: Element): boolean {
  for (let n: Element | null = el; n && n !== wrapEl; n = n.parentElement) {
    if (n.matches(INTERACTIVE)) {
      return true;
    }
  }
  return false;
}

function tokenAtPoint(x: number, y: number): HTMLElement | null {
  const el = document.elementFromPoint(x, y);
  if (!el || !wrapEl.contains(el)) {
    return null;
  }
  const t = el.closest<HTMLElement>(".tok");
  return t && !insideInteractive(t) ? t : null;
}

function selectionCollapsed(): boolean {
  return window.getSelection()?.isCollapsed ?? true;
}

function setNavigate(on: boolean): void {
  S.navigate = on;
  toggleEl.setAttribute("aria-pressed", String(on));
  const st = toggleEl.querySelector(".nt-state");
  if (st) {
    st.textContent = on ? "on" : "off";
  }
  document.body.classList.toggle("navigate", on);
  navAc?.abort(); // one abort() removes every gesture listener (spec IX-9)
  navAc = null;
  announce(on ? "Navigate mode on" : "Navigate mode off");
  if (!on) {
    return;
  }
  const ac = new AbortController();
  navAc = ac;
  const opts = { capture: true, passive: true, signal: ac.signal };
  const down = new Set<number>();
  let cand: Candidate | null = null;
  document.addEventListener(
    "pointerdown",
    (e) => {
      down.add(e.pointerId);
      cand = null;
      // Prototype convenience: mouse is accepted so a desktop preview works. The spec route is touch or pen.
      if (down.size > 1 || !e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || !selectionCollapsed()) {
        return;
      }
      const tok = tokenAtPoint(e.clientX, e.clientY);
      if (tok) {
        cand = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, tok };
      }
    },
    opts,
  );
  document.addEventListener(
    "pointermove",
    (e) => {
      if (cand && e.pointerId === cand.id && Math.hypot(e.clientX - cand.x, e.clientY - cand.y) > TAP_SLOP_PX) {
        cand = null;
      }
    },
    opts,
  );
  document.addEventListener(
    "pointercancel",
    (e) => {
      down.delete(e.pointerId);
      cand = null;
    },
    opts,
  );
  document.addEventListener(
    "pointerup",
    (e) => {
      down.delete(e.pointerId);
      const c = cand;
      cand = null;
      // The tap is judged at pointerup (WCAG 2.5.2). No timer, no preventDefault.
      if (c && e.pointerId === c.id && e.timeStamp - c.t <= TAP_MAX_MS && selectionCollapsed()) {
        if (tokenAtPoint(e.clientX, e.clientY) === c.tok) {
          openMenuFor(c.tok);
        }
      }
    },
    opts,
  );
  document.addEventListener(
    "selectionchange",
    () => {
      if (cand && !selectionCollapsed()) {
        cand = null;
      }
    },
    { passive: true, signal: ac.signal },
  );
}

/* ---------- experimental pointer and keyboard routes (spec 1.2, 2.4, 5.5) ---------- */

let tipTimer = 0;
function tip(t: HTMLElement | null): void {
  window.clearTimeout(tipTimer);
  if (!t) {
    tipEl.hidden = true;
    return;
  }
  const sym = SYMBOLS.get(t.dataset.name ?? "");
  if (!sym) {
    return;
  }
  tipTimer = window.setTimeout(() => {
    const r = t.getBoundingClientRect();
    tipEl.textContent = sym.signature;
    tipEl.hidden = false;
    tipEl.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 300))}px`;
    tipEl.style.top = `${r.bottom + 6}px`;
  }, HOVER_MS);
}

function singleSelectedToken(): HTMLElement | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    return null;
  }
  const c = sel.getRangeAt(0).startContainer;
  const t = (c instanceof Element ? c : c.parentElement)?.closest<HTMLElement>(".tok");
  return t && sel.toString() === t.textContent ? t : null;
}

codeEl.addEventListener("pointerover", (e) => {
  if (e.pointerType === "touch") {
    return;
  }
  const t = (e.target as Element).closest<HTMLElement>(".tok");
  if (t && !insideInteractive(t)) {
    tip(t);
  }
});

codeEl.addEventListener("pointerout", (e) => {
  if (!(e.relatedTarget instanceof Node && tipEl.contains(e.relatedTarget))) {
    tip(null);
  }
});

tipEl.addEventListener("pointerleave", () => tip(null));

codeEl.addEventListener("click", (e) => {
  const t = (e.target as Element).closest<HTMLElement>(".tok");
  if (!t || insideInteractive(t) || !(e.metaKey || e.ctrlKey || e.altKey)) {
    return;
  }
  const tapped = tappedFrom(t);
  const sym = tapped ? SYMBOLS.get(tapped.name) : undefined;
  if (tapped && sym && (e.metaKey || e.ctrlKey)) {
    S.active = tapped.loc;
    jumpTo(sym.decl, false);
    S.active = null;
  } else if (e.altKey) {
    openMenuFor(t);
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "Enter") {
    const t = singleSelectedToken();
    if (t) {
      openMenuFor(t);
    }
    return;
  }
  if (e.key === "Escape") {
    if (!tipEl.hidden) {
      tip(null);
    } else if (S.sheetOpen) {
      closeSheet(true);
    }
    return;
  }
  if (e.key === "Tab" && S.sheetOpen && S.detent === "full" && !mqLandscape.matches) {
    const f = [...sheetEl.querySelectorAll<HTMLElement>("button:not([hidden]),[tabindex='-1']")].filter(
      (x) => x.offsetParent !== null && !x.hasAttribute("disabled"),
    );
    const first = f[0];
    const last = f[f.length - 1];
    if (first && last) {
      // Trap only inside the extension-owned host at the modal detent (spec AX-12, IX-4).
      if (e.shiftKey && document.activeElement === first) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first.focus();
        e.preventDefault();
      }
    }
  }
});

/* ---------- sheet controls and drag (spec 2.3) ---------- */

function step(delta: number): void {
  const a = allowedDetents();
  const next = a[Math.max(0, Math.min(a.length - 1, a.indexOf(S.detent) + delta))];
  if (next) {
    setDetent(next);
  }
}

sExpand.addEventListener("click", () => step(1));
sCollapse.addEventListener("click", () => step(-1));
sClose.addEventListener("click", () => closeSheet(true));
sBack.addEventListener("click", goBack);
histBack.addEventListener("click", goBack);
histFwd.addEventListener("click", goForward);

let drag: { y: number; h: number; id: number } | null = null;
handleEl.addEventListener("pointerdown", (e) => {
  drag = { y: e.clientY, h: sheetEl.getBoundingClientRect().height, id: e.pointerId };
  handleEl.setPointerCapture(e.pointerId);
});
handleEl.addEventListener("pointermove", (e) => {
  if (drag && e.pointerId === drag.id) {
    sheetEl.style.height = `${Math.max(48, drag.h + (drag.y - e.clientY))}px`;
  }
});
function endDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.id) {
    return;
  }
  const h = sheetEl.getBoundingClientRect().height;
  drag = null;
  sheetEl.style.height = "";
  const vh = window.innerHeight;
  const px: Record<Detent, number> = { peek: Math.max(160, vh * 0.3), half: vh * 0.55, full: vh * 0.92 };
  if (h < px.peek * 0.6 && allowedDetents().includes("peek")) {
    closeSheet(true); // drag below peek closes
    return;
  }
  setDetent(allowedDetents().reduce((a, b) => (Math.abs(px[b] - h) < Math.abs(px[a] - h) ? b : a)));
}
handleEl.addEventListener("pointerup", endDrag);
handleEl.addEventListener("pointercancel", endDrag);

/* ---------- boot ---------- */

toggleEl.addEventListener("click", () => setNavigate(!S.navigate));

for (const f of FILES) {
  fileSelect.append(mk("option", "", f.path, { value: f.path }));
}
fileSelect.addEventListener("change", () => {
  renderFile(fileSelect.value);
  window.scrollTo({ top: 0, behavior: "instant" });
});

latencySelect.addEventListener("change", () => {
  S.latency = latencySelect.value === "stalled" ? Number.POSITIVE_INFINITY : Number(latencySelect.value);
});

renderFile(S.file);
syncHistoryButtons();
