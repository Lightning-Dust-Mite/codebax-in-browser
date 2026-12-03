/* CIB-63 capability probe (browser side). No libraries, no network, no persistent storage.
 * Feature detection only: nothing here is product support. Depends on probe-core.js. */
(() => {
  const C = globalThis.CIBProbeCore;
  const R = (id, status, detail, data) => C.makeResult(id, status, detail, data);
  const violations = [];
  document.addEventListener("securitypolicyviolation", (e) =>
    violations.push({ directive: e.effectiveDirective, blocked: String(e.blockedURI).slice(0, 60) }),
  );

  const WORKER_SRC = `
const nestedSrc = "postMessage('nested-ok')";
onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.op === 'ping') postMessage({ op: 'ping', ok: true });
    else if (m.op === 'nested') {
      if (typeof Worker === 'undefined') return postMessage({ op: 'nested', ok: false, unsupported: true, detail: 'Worker undefined in worker scope' });
      const w = new Worker(URL.createObjectURL(new Blob([nestedSrc], { type: 'text/javascript' })));
      w.onmessage = (ev) => { w.terminate(); postMessage({ op: 'nested', ok: true, detail: String(ev.data) }); };
      w.onerror = (ev) => { w.terminate(); postMessage({ op: 'nested', ok: false, detail: 'nested worker error: ' + ev.message }); };
    } else if (m.op === 'opfs') {
      if (!navigator.storage || !navigator.storage.getDirectory) return postMessage({ op: 'opfs', ok: false, unsupported: true, detail: 'getDirectory missing in worker' });
      const root = await navigator.storage.getDirectory();
      const name = 'cib63-probe-' + Math.random().toString(36).slice(2);
      try {
        const dir = await root.getDirectoryHandle(name, { create: true });
        const fh = await dir.getFileHandle('f', { create: true });
        if (typeof fh.createSyncAccessHandle !== 'function') return postMessage({ op: 'opfs', ok: false, unsupported: true, detail: 'createSyncAccessHandle missing' });
        const h = await fh.createSyncAccessHandle();
        let w, r, size;
        const out = new Uint8Array(4);
        try {
          w = h.write(new Uint8Array([1, 2, 3, 4]), { at: 0 });
          h.flush();
          r = h.read(out, { at: 0 });
          size = h.getSize();
        } finally {
          h.close();
        }
        postMessage({ op: 'opfs', ok: w === 4 && r === 4 && out[3] === 4 && size === 4, detail: 'wrote ' + w + ' read ' + r + ' size ' + size });
      } finally {
        await root.removeEntry(name, { recursive: true }).catch(() => {});
      }
    }
  } catch (err) {
    postMessage({ op: m.op, ok: false, detail: (err && err.name) + ': ' + (err && err.message) });
  }
};`;

  const blobUrl = (src) => URL.createObjectURL(new Blob([src], { type: "text/javascript" }));

  /** Create a dedicated worker from WORKER_SRC, send msg, resolve first reply, always terminate. */
  const INNER_TIMEOUT_MS = 2500;
  function workerCall(msg) {
    return new Promise((resolve, reject) => {
      const url = blobUrl(WORKER_SRC);
      let w;
      let timer;
      const done = (fn, v) => {
        clearTimeout(timer);
        try {
          w?.terminate();
        } catch {}
        URL.revokeObjectURL(url);
        fn(v);
      };
      try {
        w = new Worker(url);
      } catch (e) {
        return done(reject, e);
      }
      timer = setTimeout(() => done(reject, new Error(`no worker reply within ${INNER_TIMEOUT_MS} ms`)), INNER_TIMEOUT_MS);
      w.onmessage = (ev) => done(resolve, ev.data);
      w.onerror = (ev) => done(reject, new Error(`worker error: ${ev.message || "unknown"}`));
      w.postMessage(msg);
    });
  }

  const noWorker = () => typeof Worker === "undefined";

  // Hand-assembled wasm binaries (validation only for the feature probes).
  const WASM_ADD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 65, 42, 11]);
  const WASM_SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
  const WASM_THREADS = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1, 10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11]);
  const WASM_EH = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 8, 1, 6, 0, 6, 64, 25, 11, 11]);

  const hasWasm = () => typeof WebAssembly === "object" && WebAssembly !== null;
  const validateFeature = (id, bytes, label) => () => {
    if (!hasWasm()) return R(id, "UNSUPPORTED", "WebAssembly undefined");
    return WebAssembly.validate(bytes)
      ? R(id, "SUPPORTED", `${label} module validates`)
      : R(id, "UNSUPPORTED", `${label} module does not validate`);
  };

  async function wasmRoundTrip() {
    const mod = await WebAssembly.compile(WASM_ADD);
    const inst = await WebAssembly.instantiate(mod);
    return inst.exports.f();
  }

  async function withDb(fn) {
    const name = `cib63-probe-${Math.random().toString(36).slice(2)}`;
    let db;
    try {
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(name, 1);
        req.onupgradeneeded = () => req.result.createObjectStore("s");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error("open blocked"));
      });
      return await fn(db);
    } finally {
      try {
        db?.close();
      } catch {}
      await new Promise((resolve) => {
        const d = indexedDB.deleteDatabase(name);
        d.onsuccess = d.onerror = d.onblocked = () => resolve();
      });
    }
  }

  const checks = [
    {
      id: "worker.dedicated",
      fn: async () => {
        if (noWorker()) return R("worker.dedicated", "UNSUPPORTED", "Worker undefined");
        const r = await workerCall({ op: "ping" });
        return R("worker.dedicated", r.ok ? "SUPPORTED" : "ERROR", "blob-URL classic worker round trip");
      },
    },
    {
      id: "worker.module",
      fn: async () => {
        if (noWorker()) return R("worker.module", "UNSUPPORTED", "Worker undefined");
        const url = blobUrl("export const x = 1; postMessage('module-ok');");
        const before = violations.length;
        let w;
        let timer;
        try {
          return await new Promise((resolve) => {
            timer = setTimeout(() => resolve(R("worker.module", "ERROR", `no reply within ${INNER_TIMEOUT_MS} ms`)), INNER_TIMEOUT_MS);
            try {
              w = new Worker(url, { type: "module" });
            } catch (e) {
              return resolve(R("worker.module", "ERROR", C.errText(e)));
            }
            w.onmessage = () => resolve(R("worker.module", "SUPPORTED", "blob-URL module worker round trip"));
            w.onerror = (ev) =>
              resolve(
                violations.length > before
                  ? R("worker.module", "ERROR", "blocked by CSP (blob worker)")
                  : R("worker.module", "UNSUPPORTED", `module worker failed to run: ${ev.message || "no message"}`),
              );
          });
        } finally {
          clearTimeout(timer);
          w?.terminate();
          URL.revokeObjectURL(url);
        }
      },
    },
    {
      id: "worker.shared",
      fn: async () => {
        if (typeof SharedWorker === "undefined") return R("worker.shared", "UNSUPPORTED", "SharedWorker undefined");
        const url = blobUrl("onconnect = (e) => { const p = e.ports[0]; p.onmessage = () => p.postMessage('shared-ok'); };");
        let sw;
        let timer;
        try {
          return await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`no reply within ${INNER_TIMEOUT_MS} ms`)), INNER_TIMEOUT_MS);
            try {
              sw = new SharedWorker(url, { name: `cib63-${Math.random().toString(36).slice(2)}` });
            } catch (e) {
              return reject(e);
            }
            sw.onerror = (ev) => reject(new Error(`shared worker error: ${ev.message || "unknown"}`));
            sw.port.onmessage = () => resolve(R("worker.shared", "SUPPORTED", "blob-URL shared worker round trip"));
            sw.port.start();
            sw.port.postMessage("ping");
          });
        } finally {
          clearTimeout(timer);
          try {
            sw?.port.close();
          } catch {}
          URL.revokeObjectURL(url);
        }
      },
    },
    {
      id: "worker.nested",
      fn: async () => {
        if (noWorker()) return R("worker.nested", "NOT_APPLICABLE", "no Worker; nested worker cannot be tested");
        const r = await workerCall({ op: "nested" });
        if (r.ok) return R("worker.nested", "SUPPORTED", "worker created a blob worker and received a message");
        return R("worker.nested", r.unsupported ? "UNSUPPORTED" : "ERROR", r.detail);
      },
    },
    {
      id: "wasm.basic",
      fn: async () => {
        if (!hasWasm()) return R("wasm.basic", "UNSUPPORTED", "WebAssembly undefined");
        const v = await wasmRoundTrip();
        return R("wasm.basic", v === 42 ? "SUPPORTED" : "ERROR", `compile+instantiate inline module returned ${v}`);
      },
    },
    { id: "wasm.simd", fn: validateFeature("wasm.simd", WASM_SIMD, "v128 SIMD") },
    {
      id: "wasm.threads",
      fn: () => {
        if (!hasWasm()) return R("wasm.threads", "UNSUPPORTED", "WebAssembly undefined");
        const data = {
          moduleValidates: WebAssembly.validate(WASM_THREADS),
          sharedMemory: false,
          sharedMemoryError: null,
          SharedArrayBuffer: typeof SharedArrayBuffer,
          crossOriginIsolated: globalThis.crossOriginIsolated === true,
        };
        try {
          data.sharedMemory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }).buffer instanceof SharedArrayBuffer;
        } catch (e) {
          data.sharedMemoryError = C.errText(e);
        }
        const ok = data.moduleValidates && data.sharedMemory;
        return R("wasm.threads", ok ? "SUPPORTED" : "UNSUPPORTED", `validate=${data.moduleValidates} sharedMemory=${data.sharedMemory} SharedArrayBuffer=${data.SharedArrayBuffer} crossOriginIsolated=${data.crossOriginIsolated}${data.sharedMemoryError ? ` (${data.sharedMemoryError})` : ""}`, data);
      },
    },
    {
      id: "wasm.exception_handling",
      fn: validateFeature("wasm.exception_handling", WASM_EH, "legacy try/catch_all exception handling (exnref form not probed)"),
    },
    {
      id: "wasm.csp_effect",
      fn: async () => {
        if (!hasWasm()) return R("wasm.csp_effect", "NOT_APPLICABLE", "WebAssembly undefined");
        const before = violations.length;
        try {
          await wasmRoundTrip();
          return R("wasm.csp_effect", "SUPPORTED", "wasm compiles under this page's CSP", { violations: violations.slice(before) });
        } catch (e) {
          // securitypolicyviolation is dispatched asynchronously: give it a task to arrive.
          await new Promise((res) => setTimeout(res, 50));
          const seen = violations.slice(before);
          // Error text differs per engine, so it is recorded as data, never parsed into a verdict.
          // Only an observed violation event classifies the failure as CSP-caused.
          return R("wasm.csp_effect", seen.length ? "UNSUPPORTED" : "ERROR", `${seen.length ? "blocked (violation event seen)" : "failed, no violation event seen"}: ${C.errText(e)}`, {
            violations: seen,
            errorName: e && e.name,
            errorMessage: String((e && e.message) || e),
          });
        }
      },
    },
    {
      id: "idb.basic",
      fn: async () => {
        if (typeof indexedDB === "undefined") return R("idb.basic", "UNSUPPORTED", "indexedDB undefined");
        const got = await withDb(async (db) => {
          const tx = db.transaction("s", "readwrite");
          tx.objectStore("s").put(new Uint8Array([7, 8, 9]), "k");
          await new Promise((res, rej) => {
            tx.oncomplete = res;
            tx.onerror = () => rej(tx.error);
            tx.onabort = () => rej(tx.error || new Error("aborted"));
          });
          return await new Promise((res, rej) => {
            const q = db.transaction("s").objectStore("s").get("k");
            q.onsuccess = () => res(q.result);
            q.onerror = () => rej(q.error);
          });
        });
        const ok = got && got.length === 3 && got[2] === 9;
        return R("idb.basic", ok ? "SUPPORTED" : "ERROR", "open/put/get/delete a temporary database (quota abort is not simulated)");
      },
    },
    {
      id: "storage.estimate",
      fn: async () => {
        if (!navigator.storage || typeof navigator.storage.estimate !== "function")
          return R("storage.estimate", "UNSUPPORTED", "navigator.storage.estimate missing");
        const e = await navigator.storage.estimate();
        return R("storage.estimate", "SUPPORTED", `usage=${e.usage} quota=${e.quota}`, { usage: e.usage, quota: e.quota });
      },
    },
    {
      id: "storage.persist_api",
      fn: async () => {
        if (!navigator.storage) return R("storage.persist_api", "UNSUPPORTED", "navigator.storage missing");
        const hasPersist = typeof navigator.storage.persist === "function";
        const hasPersisted = typeof navigator.storage.persisted === "function";
        // persist() is never called: it can prompt. persisted() does not prompt.
        const persisted = hasPersisted ? await navigator.storage.persisted() : null;
        return R("storage.persist_api", hasPersist ? "SUPPORTED" : "UNSUPPORTED", `persist=${hasPersist} persisted()=${hasPersisted} current=${persisted}; persist() not called`, {
          hasPersist,
          hasPersisted,
          persisted,
        });
      },
    },
    {
      id: "opfs.root",
      fn: async () => {
        if (!navigator.storage || typeof navigator.storage.getDirectory !== "function")
          return R("opfs.root", "UNSUPPORTED", "navigator.storage.getDirectory missing");
        const root = await navigator.storage.getDirectory();
        const name = `cib63-probe-${Math.random().toString(36).slice(2)}`;
        try {
          const dir = await root.getDirectoryHandle(name, { create: true });
          const fh = await dir.getFileHandle("f", { create: true });
          const wr = await fh.createWritable?.();
          if (wr) {
            await wr.write("abc");
            await wr.close();
          }
          return R("opfs.root", "SUPPORTED", `directory+file created on main thread; createWritable=${Boolean(wr)}`, {
            createWritable: Boolean(wr),
          });
        } finally {
          await root.removeEntry(name, { recursive: true }).catch(() => {});
        }
      },
    },
    {
      id: "opfs.sync_access_handle",
      fn: async () => {
        if (noWorker()) return R("opfs.sync_access_handle", "NOT_APPLICABLE", "no Worker");
        if (!navigator.storage || typeof navigator.storage.getDirectory !== "function")
          return R("opfs.sync_access_handle", "NOT_APPLICABLE", "no OPFS root");
        const r = await workerCall({ op: "opfs" });
        if (r.ok) return R("opfs.sync_access_handle", "SUPPORTED", r.detail);
        return R("opfs.sync_access_handle", r.unsupported ? "UNSUPPORTED" : "ERROR", r.detail);
      },
    },
    {
      id: "broadcastchannel",
      fn: async () => {
        if (typeof BroadcastChannel === "undefined") return R("broadcastchannel", "UNSUPPORTED", "BroadcastChannel undefined");
        const name = `cib63-${Math.random().toString(36).slice(2)}`;
        const a = new BroadcastChannel(name);
        const b = new BroadcastChannel(name);
        try {
          return await new Promise((resolve) => {
            b.onmessage = (e) => resolve(R("broadcastchannel", e.data === "hi" ? "SUPPORTED" : "ERROR", "same-context channel delivered a message"));
            a.postMessage("hi");
          });
        } finally {
          a.close();
          b.close();
        }
      },
    },
    {
      id: "clone.large_arraybuffer",
      fn: async () => {
        if (typeof structuredClone !== "function") return R("clone.large_arraybuffer", "UNSUPPORTED", "structuredClone missing");
        const n = 16 * 1024 * 1024;
        const t0 = performance.now();
        const src = new ArrayBuffer(n);
        new Uint8Array(src)[n - 1] = 5;
        const copy = structuredClone(src);
        const t1 = performance.now();
        const moved = structuredClone(copy, { transfer: [copy] });
        const t2 = performance.now();
        const ok = moved.byteLength === n && copy.byteLength === 0 && new Uint8Array(moved)[n - 1] === 5 && src.byteLength === n;
        return R("clone.large_arraybuffer", ok ? "SUPPORTED" : "ERROR", `16 MiB clone ${(t1 - t0).toFixed(1)} ms; transfer ${(t2 - t1).toFixed(1)} ms; source detached after transfer=${copy.byteLength === 0}`, {
          bytes: n,
          cloneMs: t1 - t0,
          transferMs: t2 - t1,
        });
      },
    },
    {
      id: "perf.longtask",
      fn: () => {
        const types = typeof PerformanceObserver !== "undefined" ? PerformanceObserver.supportedEntryTypes || [] : null;
        if (types === null) return R("perf.longtask", "UNSUPPORTED", "PerformanceObserver undefined");
        return R("perf.longtask", types.includes("longtask") ? "SUPPORTED" : "UNSUPPORTED", `supportedEntryTypes=${types.join(",")}`);
      },
    },
    {
      id: "perf.measure_memory",
      fn: () => {
        const present = typeof performance.measureUserAgentSpecificMemory === "function";
        // Presence only: the call itself needs crossOriginIsolated and is not made here.
        return R("perf.measure_memory", present ? "SUPPORTED" : "UNSUPPORTED", `measureUserAgentSpecificMemory present=${present}; crossOriginIsolated=${globalThis.crossOriginIsolated === true}; not called`);
      },
    },
    {
      id: "lifecycle.listeners",
      fn: () => {
        const noop = () => {};
        const attached = [];
        const failed = [];
        for (const [target, ev] of [
          [document, "visibilitychange"],
          [window, "pagehide"],
          [window, "pageshow"],
          [document, "freeze"],
          [document, "resume"],
        ]) {
          try {
            target.addEventListener(ev, noop);
            target.removeEventListener(ev, noop);
            attached.push(ev);
          } catch {
            failed.push(ev);
          }
        }
        const nativeFreeze = "onfreeze" in document;
        return R("lifecycle.listeners", failed.length === 0 ? "SUPPORTED" : "ERROR", `listeners attach: ${attached.join(",")}; document.onfreeze defined=${nativeFreeze}; wasDiscarded=${document.wasDiscarded}; visibilityState=${document.visibilityState}. Listener attach is not proof the event ever fires.`, {
          nativeFreezeEvent: nativeFreeze,
          wasDiscarded: document.wasDiscarded ?? null,
        });
      },
    },
    {
      id: "idle.requestidlecallback",
      fn: async () => {
        if (typeof requestIdleCallback !== "function") return R("idle.requestidlecallback", "UNSUPPORTED", "requestIdleCallback missing");
        await new Promise((res) => requestIdleCallback(res, { timeout: 1000 }));
        return R("idle.requestidlecallback", "SUPPORTED", "callback ran");
      },
    },
    {
      id: "navigation.api",
      fn: () => {
        const ok = typeof globalThis.navigation === "object" && globalThis.navigation !== null && typeof globalThis.navigation.addEventListener === "function";
        return R("navigation.api", ok ? "SUPPORTED" : "UNSUPPORTED", ok ? "window.navigation present" : "window.navigation missing");
      },
    },
    {
      id: "input.pointer_touch",
      fn: () => {
        const mm = (q) => (typeof matchMedia === "function" ? matchMedia(q).matches : null);
        const data = {
          maxTouchPoints: navigator.maxTouchPoints ?? null,
          pointerCoarse: mm("(pointer: coarse)"),
          anyPointerCoarse: mm("(any-pointer: coarse)"),
          hoverNone: mm("(hover: none)"),
          ontouchstart: "ontouchstart" in window,
          PointerEvent: typeof PointerEvent === "function",
        };
        return R("input.pointer_touch", data.PointerEvent ? "SUPPORTED" : "UNSUPPORTED", JSON.stringify(data), data);
      },
    },
    {
      id: "viewport.visualviewport",
      fn: () => {
        const v = globalThis.visualViewport;
        if (!v) return R("viewport.visualviewport", "UNSUPPORTED", "visualViewport missing");
        return R("viewport.visualviewport", "SUPPORTED", `w=${v.width} h=${v.height} scale=${v.scale} innerWidth=${innerWidth} dpr=${devicePixelRatio}`, {
          width: v.width,
          height: v.height,
          scale: v.scale,
        });
      },
    },
    {
      id: "intl.basics",
      fn: () => {
        if (typeof Intl !== "object") return R("intl.basics", "UNSUPPORTED", "Intl undefined");
        const has = (n) => typeof Intl[n] === "function";
        const names = ["DateTimeFormat", "NumberFormat", "Collator", "PluralRules", "RelativeTimeFormat", "ListFormat", "Segmenter"];
        const present = names.filter(has);
        const core = ["DateTimeFormat", "NumberFormat", "Collator"].every(has);
        const ro = new Intl.DateTimeFormat().resolvedOptions();
        return R("intl.basics", core ? "SUPPORTED" : "UNSUPPORTED", `present=${present.join(",")}; locale=${ro.locale}; timeZone=${ro.timeZone}`);
      },
    },
  ];

  async function run() {
    const t0 = performance.now();
    const ua = navigator.userAgent;
    const q = new URLSearchParams(location.search);
    let results = [];
    try {
      results = await C.runChecks(checks);
    } catch (e) {
      results = [R("probe.fatal", "ERROR", C.errText(e))];
    }
    return {
      schema: C.REPORT_SCHEMA,
      variant: q.get("variant") || "default",
      startedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - t0),
      environment: {
        userAgent: ua,
        platform: navigator.userAgentData?.platform || navigator.platform || "",
        engine: C.detectEngine(ua),
        secureContext: globalThis.isSecureContext === true,
        crossOriginIsolated: globalThis.crossOriginIsolated === true,
        hardwareConcurrency: navigator.hardwareConcurrency ?? null,
        deviceMemoryGiB: navigator.deviceMemory ?? null,
        language: navigator.language || "",
        origin: location.origin,
      },
      cspViolations: violations.slice(0, 20),
      summary: C.summarize(results),
      results,
    };
  }

  globalThis.CIBProbe = { run, checks };
  const start = async () => {
    const report = await run();
    globalThis.__probeResult = report;
    const out = document.getElementById("out");
    if (out) out.value = JSON.stringify(report, null, 2);
    const s = document.getElementById("status");
    if (s) s.textContent = `done in ${report.durationMs} ms: ${JSON.stringify(report.summary)}`;
  };
  if (!/[?&]manual=1/.test(location.search)) start();
  else globalThis.__probeStart = start;
})();
