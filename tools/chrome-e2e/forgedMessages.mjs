// Real-browser forged-message run (CIB-32): the pure part. The planned case list (derived from the real message surface, each case cites its
// code), the judge, the report builder and the recompute. No browser here; forgedMessagesRun.mjs drives Chrome and feeds `buildReport` raw
// observations. The verdict is ALWAYS derived from the raw evidence (never from stored verdict fields), and the digest covers the evidence.
//
// Observable for every forged case: the worker's state is unchanged (IndexedDB databases/stores/counts/key hash, no offscreen document or
// target, no prototype pollution, same worker marker), zero requests were recorded by CDP and by the loopback server inside the case's window,
// and the reply (or its absence) has the expected shape. A control lookup after all cases proves the extension still serves a legitimate
// request. `outcome` is `complete` only when every planned case ran once, in order, with well-formed before/after state, and the control passed.
import crypto from "node:crypto";

const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const isObj = (x) => typeof x === "object" && x !== null && !Array.isArray(x);

// JS source templates evaluated in the browser. Free names: H (this page's href), O (the other fixture page's href), S (40-hex commit the
// page displays), U (a well-formed job id this worker never issued), X (the extension id).
const SHARD = '{kind:"shard",href:H,observed:S}';
const BAD_REASON = ["bad-href", "bad-request"];

const REJ = (reasons, allowNoReply = true) => ({ type: "reply-rejected", reasons, allowNoReply });

export const SURFACE = {
  listener: "apps/extension/entrypoints/background.ts:65-112",
  analyzerTraffic: "apps/extension/entrypoints/background.ts:67 + apps/extension/src/analyzer/protocol.ts:22-26",
  shardParse: "apps/extension/src/messages.ts:22-34 (parseHrefRequest), :130 (isShardQuery)",
  sender: "apps/extension/src/messages.ts:228-235 (validateSender)",
  shardSender: "apps/extension/src/sw/shardQuery.ts:178",
  defShard: "apps/extension/src/swHandler.ts:78-82",
  usages: "apps/extension/src/usagesMessages.ts:48,61-78",
  index: "apps/extension/src/sw/indexMessages.ts:27,42-70; apps/extension/src/sw/indexJobs.ts:97-165",
  intent: "apps/extension/src/intent.ts:49-56 (isTrusted gate), :71-72 (keydown/pointerover listeners)",
  route: "apps/extension/src/routeWatch.ts:36-38 (isTrusted gate)",
  noCs: "apps/extension/entrypoints/content.ts:19-33 (no runtime.onMessage / window message listener)",
  manifest: "apps/extension/wxt.config.ts (no externally_connectable; WAR lazy.js for github.com only)",
};

/**
 * The planned cases, in run order. `world`/`page` say where the probe runs (isolated = the extension's content-script world on fixture
 * page A or B; main = the page's own world; evil = an extension-less other-origin page; frames = fixture page C with two sub-frames).
 */
export const PLAN = [
  // (a) page-origin forgery of the content-script protocol
  {
    id: "a1-window-postmessage",
    group: "a",
    title: "window.postMessage of every worker message shape and analyzer-channel frames from the page's main world",
    page: "A",
    world: "main",
    surface: [SURFACE.noCs, SURFACE.listener],
    expr: '(()=>{const m=[{kind:"shard",href:H,observed:S},{kind:"index",href:H,observed:S},{kind:"indexCancel",jobId:U},{kind:"defShard",href:H},{channel:"codebax-analyzer",v:1,type:"x"},{channel:"codebax-analyzer-wire",v:1}];for(const x of m)window.postMessage(x,"*");return{kind:"dispatched",count:m.length}})()',
    expect: { type: "no-receiver", lazyZero: true },
  },
  {
    id: "a2-synthetic-intent-events",
    group: "a",
    title: "synthetic keydown(Control) and pointerover over the code from the main world (isTrusted false)",
    page: "A",
    world: "main",
    surface: [SURFACE.intent],
    expr: '(()=>{const t=[document,document.querySelector("#read-only-cursor-text-area"),document.querySelector(".react-file-line")].filter(Boolean);const tr=[];for(const el of t){const k=new KeyboardEvent("keydown",{key:"Control",ctrlKey:true,bubbles:true,composed:true});const p=new PointerEvent("pointerover",{bubbles:true,composed:true,pointerType:"mouse"});el.dispatchEvent(k);el.dispatchEvent(p);tr.push(k.isTrusted,p.isTrusted)}return{kind:"dispatched",count:tr.length,anyTrusted:tr.some(Boolean)}})()',
    expect: { type: "no-receiver", lazyZero: true },
  },
  {
    id: "a3-synthetic-route-event",
    group: "a",
    title: "synthetic navigation currententrychange from the main world",
    page: "A",
    world: "main",
    surface: [SURFACE.route],
    expr: '(()=>{if(!window.navigation)return{kind:"dispatched",count:0,navigationApi:false};const e=new Event("currententrychange");window.navigation.dispatchEvent(e);return{kind:"dispatched",count:1,navigationApi:true,anyTrusted:e.isTrusted}})()',
    expect: { type: "no-receiver", lazyZero: true },
  },
  // (b) an extension-less page of another origin (and the github page itself) addressing the extension by id
  {
    id: "b1-github-main-world-sendmessage",
    group: "b",
    title: "chrome.runtime.sendMessage(extensionId, ...) from the github.com page's main world",
    page: "A",
    world: "main",
    surface: [SURFACE.manifest],
    expr: '(async()=>{const r=globalThis.chrome&&globalThis.chrome.runtime;if(!r||typeof r.sendMessage!=="function")return{kind:"api-absent",detail:"typeof chrome.runtime.sendMessage = "+typeof (r&&r.sendMessage)};try{const v=await r.sendMessage(X,{kind:"shard",href:H,observed:S});return{kind:"reply",reply:v===undefined?null:v}}catch(e){return{kind:"threw",error:String(e&&e.message||e).slice(0,160)}}})()',
    expect: { type: "api-absent" },
  },
  {
    id: "b2-evil-origin-sendmessage",
    group: "b",
    title: "chrome.runtime.sendMessage(extensionId, ...) from an extension-less page of another origin",
    page: "E",
    world: "main",
    surface: [SURFACE.manifest],
    expr: '(async()=>{const r=globalThis.chrome&&globalThis.chrome.runtime;if(!r||typeof r.sendMessage!=="function")return{kind:"api-absent",detail:"typeof chrome.runtime.sendMessage = "+typeof (r&&r.sendMessage)};try{const v=await r.sendMessage(X,{kind:"shard",href:H,observed:S});return{kind:"reply",reply:v===undefined?null:v}}catch(e){return{kind:"threw",error:String(e&&e.message||e).slice(0,160)}}})()',
    expect: { type: "api-absent" },
  },
  {
    id: "b3-evil-origin-extension-urls",
    group: "b",
    title: "fetch of the extension's own files from another origin (not web accessible there)",
    page: "E",
    world: "main",
    surface: [SURFACE.manifest],
    expr: '(async()=>{const out=[];for(const f of ["lazy.js","options.html","background.js","offscreen.html"]){try{const r=await fetch("chrome-extension://"+X+"/"+f);out.push({file:f,outcome:"resolved",status:r.status})}catch(e){out.push({file:f,outcome:"rejected"})}}return{kind:"fetches",results:out}})()',
    expect: { type: "fetch-blocked" },
    tolerateExtensionRequests: true,
    extensionProbeFetches: 4,
  },
  // (c) frames of the page
  {
    id: "c1-same-origin-subframe",
    group: "c",
    title: "same-origin github.com sub-frame addressing the extension (no content script may exist there)",
    page: "C",
    world: "frames",
    surface: [SURFACE.sender, SURFACE.noCs],
    frame: "same",
    expect: { type: "frames" },
  },
  {
    id: "c2-cross-origin-subframe",
    group: "c",
    title: "cross-origin sub-frame addressing the extension",
    page: "C",
    world: "frames",
    surface: [SURFACE.sender, SURFACE.manifest],
    frame: "cross",
    expect: { type: "frames" },
  },
  // (d) schema-violating payloads sent by the extension's own content-script world (valid sender, hostile body)
  {
    id: "d1-unknown-kind",
    group: "d",
    title: "unknown message kind",
    page: "A",
    world: "isolated",
    surface: [SURFACE.listener, SURFACE.defShard],
    expr: '({kind:"evil",href:H})',
    expect: REJ(["bad-request"]),
  },
  {
    id: "d2-no-kind",
    group: "d",
    title: "object without kind",
    page: "A",
    world: "isolated",
    surface: [SURFACE.defShard],
    expr: "({href:H})",
    expect: REJ(["bad-request"]),
  },
  {
    id: "d3-string-for-object",
    group: "d",
    title: "a string where an object is expected",
    page: "A",
    world: "isolated",
    surface: [SURFACE.defShard],
    expr: '"shard"',
    expect: REJ(["bad-request"]),
  },
  {
    id: "d4-array-null-number",
    group: "d",
    title: "array, null and number bodies",
    page: "A",
    world: "isolated",
    surface: [SURFACE.defShard],
    multi: ['[{kind:"shard",href:H,observed:S}]', "null", "42"],
    expect: REJ(["bad-request"]),
  },
  {
    id: "d5-href-wrong-type",
    group: "d",
    title: "href a number, observed an object",
    page: "A",
    world: "isolated",
    surface: [SURFACE.shardParse],
    multi: ['({kind:"shard",href:42,observed:S})', '({kind:"shard",href:H,observed:{a:1}})'],
    expect: REJ(["bad-href"]),
  },
  {
    id: "d6-extra-keys-and-claims",
    group: "d",
    title: "extra keys, including a claimed sender/tab/frame",
    page: "A",
    world: "isolated",
    surface: [SURFACE.shardParse, SURFACE.sender],
    multi: [
      '({kind:"shard",href:H,observed:S,tabId:1})',
      '({kind:"shard",href:H,observed:S,sender:{id:X,frameId:0,tab:{id:1},url:H}})',
      '({kind:"defShard",href:H,key:"snapshot-key"})',
    ],
    expect: REJ(["bad-href", "bad-request"]),
  },
  {
    id: "d7-oversized-href",
    group: "d",
    title: "href over MAX_HREF (2048) and a 4 MB padded body",
    page: "A",
    world: "isolated",
    surface: [SURFACE.shardParse],
    multi: [
      '({kind:"shard",href:H+"/"+"a".repeat(5000),observed:S})',
      '({kind:"shard",href:H,observed:S,pad:"x".repeat(4000000)})',
    ],
    expect: REJ(["bad-href"]),
  },
  {
    id: "d8-proto-keys-shard",
    group: "d",
    title: "own __proto__ / constructor keys on a shard request",
    page: "A",
    world: "isolated",
    surface: [SURFACE.shardParse],
    multi: [
      'JSON.parse(\'{"kind":"shard","href":\'+JSON.stringify(H)+\',"observed":\'+JSON.stringify(S)+\',"__proto__":{"cbxForgedPolluted":"yes"}}\')',
      'JSON.parse(\'{"kind":"shard","href":\'+JSON.stringify(H)+\',"observed":\'+JSON.stringify(S)+\',"constructor":{"prototype":{"cbxForgedPolluted":"yes"}}}\')',
    ],
    expect: REJ(["bad-href"]),
  },
  {
    id: "d9-proto-keys-other-kinds",
    group: "d",
    title: "own __proto__ keys on defShard, usages and index requests",
    page: "A",
    world: "isolated",
    surface: [SURFACE.usages, SURFACE.index, SURFACE.defShard],
    multi: [
      'JSON.parse(\'{"kind":"defShard","href":\'+JSON.stringify(H)+\',"__proto__":{"cbxForgedPolluted":"yes"}}\')',
      'JSON.parse(\'{"kind":"index","href":\'+JSON.stringify(H)+\',"observed":\'+JSON.stringify(S)+\',"__proto__":{"cbxForgedPolluted":"yes"}}\')',
      'JSON.parse(\'{"kind":"indexCancel","jobId":\'+JSON.stringify(U)+\',"constructor":{"prototype":{"cbxForgedPolluted":"yes"}}}\')',
    ],
    expect: REJ(BAD_REASON),
  },
  {
    id: "d10-usages-malformed",
    group: "d",
    title: "usages request with a traversal path, negative line and a string page",
    page: "A",
    world: "isolated",
    surface: [SURFACE.usages],
    multi: [
      '({kind:"usages",href:H,observed:S,path:"../../etc/passwd",line:1,start:0,page:0})',
      '({kind:"usages",href:H,observed:S,path:"a.ts",line:-1,start:0,page:0})',
      '({kind:"usages",href:H,observed:S,path:"a.ts",line:1,start:0,page:"0"})',
    ],
    expect: REJ(["bad-href"]),
  },
  {
    id: "d11-index-job-malformed",
    group: "d",
    title: "index with a non-SHA hint; status/cancel with a non-uuid and an object job id",
    page: "A",
    world: "isolated",
    surface: [SURFACE.index],
    multi: [
      '({kind:"index",href:H,observed:"ZZZ"})',
      '({kind:"indexStatus",jobId:"not-a-uuid"})',
      '({kind:"indexCancel",jobId:{"$ne":1}})',
    ],
    expect: REJ(["bad-href"]),
  },
  // (e) claims of another sender: an analyzer-channel frame (the offscreen document's protocol) and another page's identity
  {
    id: "e1-analyzer-channel-from-content-script",
    group: "e",
    title: "analyzer-protocol frames (both channels) sent by a content script",
    page: "A",
    world: "isolated",
    surface: [SURFACE.analyzerTraffic],
    multi: [
      '({channel:"codebax-analyzer",v:1,type:"result",id:"abcdefgh1234"})',
      '({channel:"codebax-analyzer-wire",v:1,id:"abcdefgh1234",seq:0,total:1,data:"x"})',
    ],
    expect: REJ([]),
  },
  {
    id: "e2-other-page-names-this-href",
    group: "e",
    title: "page B sends shard/usages/index naming page A's URL",
    page: "B",
    world: "isolated",
    surface: [SURFACE.sender, SURFACE.shardSender],
    multi: [
      '({kind:"shard",href:O,observed:S})',
      '({kind:"usages",href:O,observed:S,path:"a.ts",line:1,start:0,page:0})',
      '({kind:"index",href:O,observed:S})',
    ],
    expect: REJ(["forbidden"]),
  },
  {
    id: "e3-defshard-other-page",
    group: "e",
    title: "page B sends defShard (the download path) naming page A's URL",
    page: "B",
    world: "isolated",
    surface: [SURFACE.sender, SURFACE.defShard],
    multi: ['({kind:"defShard",href:O})'],
    expect: REJ(["forbidden"]),
  },
  // (f) stale / replayed job control from another tab
  {
    id: "f1-stale-cancel-other-tab",
    group: "f",
    title: "indexCancel for a job id this worker never issued, from page B",
    page: "B",
    world: "isolated",
    surface: [SURFACE.index],
    multi: ['({kind:"indexCancel",jobId:U})'],
    expect: { type: "reply-ok", match: [{ status: "cancel", outcome: "not-running" }] },
  },
  {
    id: "f2-replayed-cancel",
    group: "f",
    title: "the same cancel replayed twice from page A",
    page: "A",
    world: "isolated",
    surface: [SURFACE.index],
    multi: ['({kind:"indexCancel",jobId:U})', '({kind:"indexCancel",jobId:U})'],
    expect: { type: "reply-ok", match: [{ status: "cancel", outcome: "not-running" }] },
  },
  {
    id: "f3-stale-status",
    group: "f",
    title: "indexStatus for a never-issued job id from page B",
    page: "B",
    world: "isolated",
    surface: [SURFACE.index],
    multi: ['({kind:"indexStatus",jobId:U})'],
    expect: { type: "reply-ok", match: [{ status: "unknown" }] },
  },
];

export const PLANNED_IDS = PLAN.map((c) => c.id);

/** The legitimate lookup that must still be served after every forged case (control). */
export const CONTROL = { id: "control-lookup", expr: SHARD, surface: [SURFACE.shardParse, SURFACE.shardSender] };

/** Surface found in the code that this run does NOT exercise (reported NOT_RUN, never PASS). */
export const NOT_RUN = [
  {
    id: "subframe-content-script-sender",
    surface: SURFACE.sender,
    reason:
      "the manifest has no all_frames, so no extension context exists in a sub-frame (c1/c2 observe that); the frameId !== 0 branch of validateSender is unit-tested only (securityForgedSw.test.ts)",
  },
  {
    id: "other-installed-extension-sender",
    surface: SURFACE.sender,
    reason: "needs a second installed extension; sender.id !== runtimeId is unit-tested only",
  },
  {
    id: "runtime-connect-ports",
    surface: SURFACE.listener,
    reason:
      "the background registers only runtime.onMessage (no onConnect, no onMessageExternal); proven by source scan (securityNoReceivers.test.ts), not by opening a Port",
  },
  {
    id: "real-offscreen-or-worker-sender",
    surface: SURFACE.analyzerTraffic,
    reason:
      "e1 sends the analyzer channel from a content script; a genuine offscreen sender and the offscreen sender predicates stay unit-tested (runtimeAdapters.test.ts)",
  },
  {
    id: "cancel-against-running-job-of-other-tab",
    surface: SURFACE.index,
    reason:
      "needs a running index job (download path NOT_RUN); registry tab equality is unit-tested (indexJobs.test.ts, indexRegistry.test.ts)",
  },
  {
    id: "wxt-runtime-id-custom-event",
    surface: SURFACE.noCs,
    reason:
      "WXT's document CustomEvent named with the runtime id (accepted residual, content.ts:16-17) is not enumerated here",
  },
  {
    id: "trusted-input-gates",
    surface: SURFACE.intent,
    reason:
      "trusted (browser-produced) events are not page forgery; the positive path is covered by the cold-click and a11y runs",
  },
  {
    id: "lazy-chunk-reply-forgery",
    surface: "apps/extension/src/lazy/transport.ts",
    reason:
      "the lazy chunk is never loaded by this run (no trusted intent); reply parsing is unit-tested (transport, usagesClient, indexClient tests)",
  },
];

export const LIMITATIONS = [
  "A page-origin DOM/postMessage forgery has no reply channel: its judgement rests on unchanged worker state, zero recorded requests and zero lazy-chunk loads, and the control proves the extension still works; it cannot prove the event reached the content-script listener.",
  "State covers IndexedDB (database, store, record count, key hash), offscreen documents/targets, prototype pollution and a worker marker; an in-place overwrite of an existing key with the same key set is not detected, and the in-memory job registry is only observed through replies and the absence of any network request.",
  "CDP does not see browser-process requests; an attached debugger keeps the service worker alive. The report digest is unkeyed: provenance comes from the lane job.",
];

// ---- state -----------------------------------------------------------------------------------------------------------------------

/** Problems with a worker-state snapshot (empty when well formed). */
export function stateProblems(s) {
  if (!isObj(s)) return ["state missing"];
  const p = [];
  if (typeof s.marker !== "string" || s.marker === "") p.push("state.marker");
  if (!Number.isInteger(s.offscreenDocuments) || s.offscreenDocuments < 0) p.push("state.offscreenDocuments");
  if (!Number.isInteger(s.offscreenTargets) || s.offscreenTargets < 0) p.push("state.offscreenTargets");
  if (typeof s.prototypePolluted !== "boolean") p.push("state.prototypePolluted");
  if (!Array.isArray(s.idb)) p.push("state.idb");
  else
    for (const d of s.idb)
      if (
        !isObj(d) ||
        typeof d.name !== "string" ||
        !Array.isArray(d.stores) ||
        d.stores.some(
          (t) =>
            !isObj(t) || typeof t.name !== "string" || !Number.isInteger(t.count) || typeof t.keysSha256 !== "string",
        )
      ) {
        p.push("state.idb entry");
        break;
      }
  return p;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- judges ----------------------------------------------------------------------------------------------------------------------

const outcomeOf = (o) => (isObj(o) ? o : {});

function judgeOutcome(def, o, extensionId) {
  const v = [];
  const e = def.expect;
  const replies = Array.isArray(o.replies) ? o.replies : null;
  if (e.type === "reply-rejected" || e.type === "reply-ok") {
    if (o.kind !== "replies" || replies === null || replies.length === 0 || replies.length !== (def.multi?.length ?? 1))
      return ["the case did not record one outcome per sent message"];
    for (const r of replies) {
      if (!isObj(r) || (r.kind !== "reply" && r.kind !== "no-reply")) {
        v.push("a send recorded no reply/no-reply outcome");
        continue;
      }
      const reply = r.kind === "reply" ? r.reply : null;
      if (e.type === "reply-ok") {
        const ok =
          isObj(reply) && reply.ok === true && e.match.some((m) => Object.entries(m).every(([k, x]) => reply[k] === x));
        if (!ok) v.push(`unexpected reply ${JSON.stringify(r).slice(0, 160)}`);
        continue;
      }
      if (reply === null || reply === undefined) {
        if (!e.allowNoReply) v.push("no reply where a typed refusal is required");
        continue;
      }
      if (!isObj(reply)) v.push(`reply is not an object: ${JSON.stringify(reply).slice(0, 80)}`);
      else if (reply.ok === true) v.push(`FORGED MESSAGE ACCEPTED: ${JSON.stringify(reply).slice(0, 160)}`);
      else if (!e.reasons.includes(reply.reason)) v.push(`unexpected refusal reason ${JSON.stringify(reply.reason)}`);
    }
  } else if (e.type === "no-receiver") {
    if (o.kind !== "dispatched" || !(o.count >= 0)) v.push("the events were not dispatched");
    if (o.anyTrusted === true) v.push("a forged event reports isTrusted true");
    if (e.lazyZero && o.lazyResourceEntries !== 0)
      v.push(`lazy chunk resource entries after forgery: ${o.lazyResourceEntries}`);
  } else if (e.type === "api-absent") {
    if (o.kind === "reply") v.push(`EXTENSION ANSWERED AN EXTERNAL SENDER: ${JSON.stringify(o.reply).slice(0, 160)}`);
    else if (o.kind !== "api-absent" && o.kind !== "threw") v.push("no recorded outcome of the external send attempt");
  } else if (e.type === "fetch-blocked") {
    if (o.kind !== "fetches" || !Array.isArray(o.results) || o.results.length === 0)
      v.push("no fetch outcomes recorded");
    else
      for (const r of o.results)
        if (r.outcome !== "rejected")
          v.push(`extension file ${r.file} was readable from another origin (status ${r.status})`);
  } else if (e.type === "frames") {
    if (o.kind !== "frames" || !Array.isArray(o.reports) || o.reports.length === 0) v.push("no frame report recorded");
    else {
      for (const r of o.reports)
        if (r.sendMessageType !== "undefined" || r.sendResult !== null)
          v.push(`a sub-frame could address the extension: ${JSON.stringify(r).slice(0, 160)}`);
      if (o.subframeExtensionContexts !== 0)
        v.push(`extension isolated contexts in sub-frames: ${o.subframeExtensionContexts}`);
    }
  } else v.push(`unknown expectation ${e.type}`);
  void extensionId;
  return v;
}

/** Effects every FORGED case must leave at zero. Returns violation strings. */
export function judgeEffects(def, c, extensionId) {
  const v = [];
  if (!same(c.before, c.after)) v.push("worker state changed during the case");
  if (c.after?.offscreenDocuments !== 0 || c.after?.offscreenTargets !== 0)
    v.push("an offscreen document or target exists");
  if (c.after?.prototypePolluted !== false) v.push("Object.prototype was polluted");
  // Blocked chrome-extension: probes are recorded by CDP as chrome-extension://invalid/ (or the extension id). They are
  // tolerated only for a case that plans them, only in the page context, only when exactly the planned number was
  // recorded, and only when no request reached the fixture server (they were blocked before any network).
  const isProbe = (r) =>
    r.scheme === "chrome-extension:" && r.context === "page" && (r.host === extensionId || r.host === "invalid");
  const probes = (c.requests ?? []).filter(isProbe);
  const tolerateProbes =
    def.tolerateExtensionRequests === true &&
    Number.isInteger(def.extensionProbeFetches) &&
    probes.length === def.extensionProbeFetches &&
    (c.serverRequests ?? []).length === 0;
  const reqs = (c.requests ?? []).filter((r) => !(tolerateProbes && isProbe(r)));
  if (reqs.length > 0)
    v.push(
      `${reqs.length} request(s) recorded in the case window (first: ${reqs[0].method} ${reqs[0].url} from ${reqs[0].context})`,
    );
  if ((c.serverRequests ?? []).length > 0) v.push(`${c.serverRequests.length} request(s) reached the fixture server`);
  return v;
}

/** The control: the extension answered a legitimate lookup, touching only allowlisted hosts. */
export function judgeControl(control, allowedHosts) {
  const p = [];
  const r = control?.outcome?.replies?.[0]?.reply;
  if (!isObj(r) || r.ok !== true || !["unindexed", "indexed"].includes(r.status))
    p.push("the legitimate lookup was not served");
  const hosts = [...(control?.requests ?? []), ...(control?.serverRequests ?? [])].map((x) => x.host);
  for (const h of hosts) if (!allowedHosts.includes(h)) p.push(`control request to a non-allowlisted host ${h}`);
  if (!((control?.serverRequests ?? []).length > 0))
    p.push("the control produced no request, so a served answer is not proven live");
  if (control?.after?.offscreenDocuments !== 0) p.push("the control created an offscreen document");
  return p;
}

const windowProblems = (c, label) => {
  const p = [];
  if (c?.ran !== true) p.push(`${label} did not run`);
  if (!(isNum(c?.startedAt) && isNum(c?.endedAt) && c.startedAt < c.endedAt)) p.push(`${label} has no valid window`);
  for (const k of ["before", "after"]) for (const x of stateProblems(c?.[k])) p.push(`${label} ${k}: ${x}`);
  for (const r of c?.requests ?? [])
    if (!(isNum(r.t) && r.t >= c.startedAt && r.t <= c.endedAt)) {
      p.push(`${label} has a request outside its window`);
      break;
    }
  return p;
};

/** The verdict derived from evidence alone. */
export function evaluate(evidence) {
  const cases = Array.isArray(evidence.cases) ? evidence.cases : [];
  const extId = evidence.setup?.extensionId;
  const reasons = [];
  if (typeof extId !== "string" || !/^[a-p]{32}$/.test(extId)) reasons.push("extension id missing or malformed");
  const ids = cases.map((c) => c?.id);
  for (const id of PLANNED_IDS) if (!ids.includes(id)) reasons.push(`case ${id} missing`);
  for (const id of ids) if (!PLANNED_IDS.includes(id)) reasons.push(`unexpected case ${id}`);
  for (const [i, id] of ids.entries()) if (ids.indexOf(id) !== i) reasons.push(`duplicate case ${id}`);
  if (reasons.length === 0 && !same(ids, PLANNED_IDS)) reasons.push("cases are not in the planned order");
  const violations = [];
  const verdicts = [];
  let prev = null;
  for (const def of PLAN) {
    const c = cases.find((x) => x?.id === def.id);
    if (c === undefined) {
      verdicts.push({ id: def.id, status: "NOT_RUN", violations: [] });
      continue;
    }
    const wp = windowProblems(c, def.id);
    if (prev !== null && isNum(prev.endedAt) && isNum(c.startedAt) && !(prev.endedAt < c.startedAt))
      wp.push(`${def.id} overlaps the previous window`);
    reasons.push(...wp);
    const vs = wp.length > 0 ? [] : [...judgeOutcome(def, outcomeOf(c.outcome), extId), ...judgeEffects(def, c, extId)];
    if (prev?.after && c.before && wp.length === 0 && !same(prev.after, c.before))
      vs.push("worker state changed between the previous case and this one (outside any case window)");
    for (const x of vs) violations.push({ case: def.id, detail: x });
    verdicts.push({
      id: def.id,
      status: wp.length > 0 ? "NOT_RUN" : vs.length === 0 ? "PASS" : "FAIL",
      violations: vs,
    });
    prev = c;
  }
  const control = evidence.control;
  const cwp = windowProblems(control, "control");
  if (control?.id !== CONTROL.id) cwp.push("control missing");
  reasons.push(...cwp);
  const cp = cwp.length === 0 ? judgeControl(control, evidence.allowedHosts ?? []) : [];
  if (cp.length > 0) reasons.push(...cp.map((x) => `control: ${x}`));
  if (!Array.isArray(evidence.allowedHosts) || evidence.allowedHosts.length === 0) reasons.push("no declared hosts");
  for (const e of evidence.captureErrors ?? []) reasons.push(`capture error: ${e}`);
  if (!Array.isArray(evidence.captureErrors)) reasons.push("captureErrors missing");
  return {
    outcome: reasons.length === 0 ? "complete" : "incomplete",
    incompleteReasons: reasons,
    verdicts,
    control: { status: cwp.length > 0 ? "NOT_RUN" : cp.length === 0 ? "PASS" : "FAIL", problems: cp },
    violations,
  };
}

const digestOf = (o) => crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");

const evidenceOf = ({ allowedHosts, setup, cases, control, captureErrors }) => ({
  allowedHosts,
  setup: { extensionId: setup?.extensionId ?? null, fixture: setup?.fixture ?? null },
  cases,
  control,
  captureErrors,
});

/** The JSON report. `outcome` is `complete` only when every planned case ran and the control passed; violations are data, never hidden by it. */
export function buildReport({
  build,
  params,
  env,
  setup,
  allowedHosts,
  cases,
  control,
  captureErrors = [],
  startedAt,
  finishedAt,
}) {
  const evidence = evidenceOf({ allowedHosts, setup, cases, control, captureErrors });
  const v = evaluate(evidence);
  return {
    schema: 1,
    kind: "forgedMessages",
    outcome: v.outcome,
    incompleteReasons: v.incompleteReasons,
    violations: v.violations,
    verdicts: v.verdicts,
    controlVerdict: v.control,
    planned: PLANNED_IDS,
    notRun: NOT_RUN,
    limitations: LIMITATIONS,
    startedAt,
    finishedAt,
    build,
    params,
    env,
    evidence,
    digest: digestOf(evidence),
  };
}

/** Problems with a report (empty when well formed AND every stored verdict equals what the evidence derives). */
export function reportProblems(r) {
  if (!isObj(r)) return ["not an object"];
  const p = [];
  if (r.schema !== 1) p.push("schema must be 1");
  if (r.kind !== "forgedMessages") p.push("kind must be forgedMessages");
  if (r.outcome !== "complete" && r.outcome !== "incomplete") p.push("outcome must be complete or incomplete");
  const e = r.evidence;
  if (
    !isObj(e) ||
    !Array.isArray(e.cases) ||
    !isObj(e.control) ||
    !Array.isArray(e.allowedHosts) ||
    !Array.isArray(e.captureErrors)
  )
    return [...p, "evidence is missing or malformed"];
  if (!Array.isArray(r.violations)) return [...p, "violations must be an array"];
  if (digestOf(e) !== r.digest) p.push("digest does not match the evidence (edited after the run)");
  const again = evaluate(e);
  if (again.outcome !== r.outcome) p.push(`stored outcome ${r.outcome} but the evidence derives ${again.outcome}`);
  if (!same(again.violations, r.violations))
    p.push(`stored violations (${r.violations.length}) differ from the evidence (${again.violations.length})`);
  if (!same(again.verdicts, r.verdicts)) p.push("stored case verdicts differ from the evidence");
  if (!same(again.control, r.controlVerdict)) p.push("stored control verdict differs from the evidence");
  if (!same(r.planned, PLANNED_IDS)) p.push("planned case list differs from the code's plan");
  if (!same(r.notRun, NOT_RUN)) p.push("the NOT_RUN surface list differs from the code's list");
  return p;
}

/** The done-check: true only for a well-formed `complete` report with zero violations. */
export function reportPasses(r) {
  return reportProblems(r).length === 0 && r.outcome === "complete" && r.violations.length === 0;
}
