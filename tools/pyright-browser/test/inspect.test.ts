import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Classification, scanDir, scanSource } from "../src/inspect.ts";

const one = (code: string, rule: string) => scanSource("x.js", code).filter((f) => f.rule === rule);

describe("scanSource positives", () => {
  it.each([
    ["var a=eval(s);", "eval", "blocking"],
    ["var f=new Function('a','return a');", "Function", "blocking"],
    ['var f=Function("a","return a");', "Function", "blocking"],
    ['setTimeout("go()",0);', "timer-string", "blocking"],
    ['importScripts("https://cdn.example/x.js");', "importScripts", "blocking"],
    ['importScripts("//cdn.example/x.js");', "importScripts", "blocking"],
    ["importScripts(u);", "importScripts", "needs-replacement"],
    ['import("https://cdn.example/x.js");', "dynamic-import", "blocking"],
    ["import(spec);", "dynamic-import", "needs-replacement"],
    ['document.write("<b>")', "document.write", "blocking"],
    ['el.setAttribute("onclick","x()")', "inline-handler-attr", "blocking"],
    ["h='<a onclick=\"x()\">'", "inline-handler-attr", "blocking"],
    ["fetch(u).then(r)", "fetch", "needs-replacement"],
    ["self.fetch(u)", "fetch", "needs-replacement"],
    ["var x=new XMLHttpRequest();", "XMLHttpRequest", "needs-replacement"],
    ["x.open('GET',url,false)", "sync-xhr-open", "needs-replacement"],
    ["x.open('GET',url,!1)", "sync-xhr-open", "needs-replacement"],
    ["new WebSocket(u)", "WebSocket", "needs-replacement"],
    ["new EventSource(u)", "EventSource", "needs-replacement"],
    ["navigator.sendBeacon(u,d)", "sendBeacon", "needs-replacement"],
  ] as [string, string, Classification][])("%s -> %s %s", (code, rule, cls) => {
    const hits = one(code, rule);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.classification).toBe(cls);
    expect(hits[0]?.justification.length).toBeGreaterThan(10);
  });

  it("classifies a constant global probe as benign and reports it", () => {
    const hits = one('var g=Function("return this")();', "Function");
    expect(hits).toHaveLength(1);
    expect(hits[0]?.classification).toBe("benign");
  });

  it("classifies same-origin relative dynamic import as benign", () => {
    expect(one('import("./chunk.js")', "dynamic-import")[0]?.classification).toBe("benign");
  });

  it("classifies typeof feature detection as benign", () => {
    expect(one("if(typeof XMLHttpRequest!=='undefined'){}", "XMLHttpRequest")[0]?.classification).toBe("benign");
    expect(one("typeof WebSocket", "WebSocket")[0]?.classification).toBe("benign");
  });

  it("reports offset, line and bounded context", () => {
    const code = `var a=1;\n${"x".repeat(200)}\nvar b=eval("1");\n`;
    const [f] = one(code, "eval");
    expect(f?.offset).toBe(code.indexOf("eval"));
    expect(f?.line).toBe(3);
    expect(f?.context.length).toBeLessThan(140);
    expect(f?.context).toContain('eval("1")');
  });
});

describe("scanSource negatives", () => {
  it.each([
    "var medieval=1; retrieval(2); obj.eval2(3);",
    "var f=fetchData(1); prefetch(2); refetch(3);",
    "class A{ afunction(){} } var Functions=1; MyFunction('x');",
    "foo.import(x); important(1);",
    "var XMLHttpRequestLike=1; const MyWebSocket=2;",
    "x.open('GET',url,true); y.open(a,b)",
    "setTimeout(function(){},0); setTimeout(()=>1,10);",
    "el.addEventListener('click',h); el.setAttribute('class','a');",
    "var s='button1'; const online=1;",
  ])("no findings for %s", (code) => {
    expect(scanSource("x.js", code)).toEqual([]);
  });
});

describe("scanDir", () => {
  it("scans every js chunk recursively and lists non-js files as unscanned", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inspect-"));
    try {
      fs.mkdirSync(path.join(dir, "sub"));
      fs.writeFileSync(path.join(dir, "a.js"), "eval(1)");
      fs.writeFileSync(path.join(dir, "sub", "b.mjs"), "new XMLHttpRequest()");
      fs.writeFileSync(path.join(dir, "sub", "c.cjs"), "var ok=1;");
      fs.writeFileSync(path.join(dir, "d.wasm"), "\0asm");
      fs.writeFileSync(path.join(dir, "e.js.map"), "{}");
      const r = scanDir(dir);
      expect(r.scannedFiles).toEqual(["a.js", "sub/b.mjs", "sub/c.cjs"]);
      expect(r.unscannedFiles).toEqual(["d.wasm", "e.js.map"]);
      expect(r.counts).toEqual({ blocking: 1, "needs-replacement": 1, "needs-review": 0, benign: 0 });
      expect(r.findings.map((f) => f.file)).toEqual(["a.js", "sub/b.mjs"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
