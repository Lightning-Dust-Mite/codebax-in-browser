import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Classification, disallowedUnscanned, scanDir, scanSource } from "../src/inspect.ts";

const hits = (code: string, rule: string, file = "x.js") => scanSource(file, code).filter((f) => f.rule === rule);

describe("hardened detection", () => {
  it.each([
    ["window.eval(s)", "eval", "blocking"],
    ["self.eval(s)", "eval", "blocking"],
    ["globalThis.eval(s)", "eval", "blocking"],
    ["(0,eval)(s)", "indirect-eval", "blocking"],
    ["(0, self.eval)(s)", "indirect-eval", "blocking"],
    ["new Function(x)", "Function", "blocking"],
    ["Function(x)", "Function", "blocking"],
    ["new self.Function('a')", "Function", "blocking"],
    ["globalThis.Function(code)", "Function", "blocking"],
    ["setTimeout(code,10)", "timer-variable", "needs-replacement"],
    ["setInterval(code)", "timer-variable", "needs-replacement"],
    ["new window.XMLHttpRequest()", "XMLHttpRequest", "needs-replacement"],
    ["new self.WebSocket(u)", "WebSocket", "needs-replacement"],
    ["new globalThis.EventSource(u)", "EventSource", "needs-replacement"],
    ["var f=fetch;f(u)", "alias", "needs-replacement"],
    ["var F=Function;", "alias", "needs-replacement"],
    ["g(a,eval)", "alias", "needs-replacement"],
    ["var X=self.XMLHttpRequest;", "alias", "needs-replacement"],
    ["self['eval'](s)", "computed-access", "needs-review"],
    ["self['fetch'](u)", "computed-access", "needs-review"],
    ['self["Function"]("x")', "computed-access", "needs-review"],
    ["var s='\\u0066etch';", "unicode-escape", "needs-review"],
    ["\\u{65}val(1)", "unicode-escape", "needs-review"],
    ["document['write']('x')", "document.write", "blocking"],
    ["el.setAttribute('onload','x()')", "inline-handler-attr", "blocking"],
    ["el.onclick='x()'", "handler-property", "blocking"],
    ["el.onclick=function(){}", "handler-property", "benign"],
    ["x.open('GET',base+enc(name),false)", "sync-xhr-open", "needs-replacement"],
    ["x.open('GET',u(a,b),!1,null)", "sync-xhr-open", "needs-replacement"],
  ] as [string, string, Classification][])("%s -> %s %s", (code, rule, cls) => {
    const h = hits(code, rule);
    expect(h.length).toBeGreaterThan(0);
    expect(h[0]?.classification).toBe(cls);
  });

  it("flags inline html scripts and handlers, not external scripts", () => {
    const html = '<script src="a.js"></script><script>go()</script><a onclick="x()">y</a>';
    expect(hits(html, "inline-script", "p.html")).toHaveLength(1);
    expect(hits(html, "inline-handler-attr", "p.html")).toHaveLength(1);
    expect(hits("<script>go()</script>", "inline-script", "p.js")).toEqual([]);
  });

  it("does not report plain window.fetch-free code or the global-probe as blocking", () => {
    expect(hits("var g=Function('return this')();", "Function")[0]?.classification).toBe("benign");
    expect(scanSource("x.js", "var a=b.eval2(c); var w=window.name; x.once=1; a==b")).toEqual([]);
  });
});

describe("performance", () => {
  it("scans 100k findings in under 2 seconds", () => {
    const text = "eval(1);\n".repeat(100_000);
    const c0 = process.cpuUsage();
    const f = scanSource("big.js", text);
    const c = process.cpuUsage(c0);
    const ms = (c.user + c.system) / 1000; // CPU time, so parallel workspace load cannot flake the bound
    expect(f.filter((x) => x.rule === "eval")).toHaveLength(100_000);
    expect(f[99_999]?.line).toBe(100_000);
    expect(ms).toBeLessThan(2000);
  });
});

describe("unscanned files", () => {
  it("lists every non-js/html file and honours the allow list", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "unscanned-"));
    try {
      fs.writeFileSync(path.join(dir, "a.js"), "var a=1;");
      fs.writeFileSync(path.join(dir, "p.html"), "<script>x()</script>");
      fs.writeFileSync(path.join(dir, "m.wasm"), "\0asm");
      fs.writeFileSync(path.join(dir, "a.js.map"), "{}");
      const r = scanDir(dir);
      expect(r.scannedFiles).toEqual(["a.js", "p.html"]);
      expect(r.counts.blocking).toBe(1);
      expect(disallowedUnscanned(r, [])).toEqual(["a.js.map", "m.wasm"]);
      expect(disallowedUnscanned(r, [".map"])).toEqual(["m.wasm"]);
      expect(disallowedUnscanned(r, [".MAP", ".wasm"])).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("CLI exit codes", () => {
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "inspect-cli.ts");
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 20_000 });
  const withDir = (files: Record<string, string>, fn: (d: string) => void) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cli-"));
    try {
      for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, n), c);
      fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it("exits 0 on a clean dir, 1 on blocking, 2 on usage errors", { timeout: 120_000 }, () => {
    withDir({ "a.js": "var a=1;" }, (d) => expect(run(d).status).toBe(0));
    withDir({ "a.js": "new Function(x)" }, (d) => {
      const r = run(d);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("BLOCKING a.js:1");
    });
    expect(run().status).toBe(2);
    expect(run("--strict").status).toBe(2);
    expect(run(path.join(os.tmpdir(), "no-such-dir-cib22")).status).toBe(2);
    withDir({ "a.js": "1" }, (d) => {
      expect(run(d, "--json").status).toBe(2);
      expect(run(d, "--bogus").status).toBe(2);
    });
  });

  it("exits 1 on needs-replacement only with --strict and prints unscanned names", { timeout: 120_000 }, () => {
    withDir({ "a.js": "var f=fetch;", "a.js.map": "{}" }, (d) => {
      expect(run(d, "--allow-unscanned", ".map").status).toBe(0);
      expect(run(d, "--allow-unscanned", ".map", "--strict").status).toBe(1);
      const r = run(d);
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("UNSCANNED (not allowed) a.js.map");
    });
  });
});
