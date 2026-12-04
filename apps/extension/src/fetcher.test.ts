import { describe, expect, it } from "vitest";
import { ALLOWED_HOSTS, codeloadUrl, type FetchOutcome, fetchSnapshotTar, isAllowedUrl } from "./fetcher";

const SHA = "a".repeat(40);

async function gzip(text: string): Promise<Uint8Array> {
  const pair = (s: CompressionStream) => s as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const src = new Response(text).body as ReadableStream<Uint8Array>;
  return new Uint8Array(await new Response(src.pipeThrough(pair(new CompressionStream("gzip")))).arrayBuffer());
}

const bytes = (b: Uint8Array | null | undefined): Blob | null =>
  b === undefined || b === null ? null : new Blob([b as BlobPart]);

function reply(init: {
  status?: number;
  headers?: Record<string, string>;
  body?: Uint8Array | null;
  url?: string;
}): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const res = new Response(bytes(init.body), {
      status: init.status ?? 200,
      headers: init.headers ?? {},
    });
    Object.defineProperty(res, "url", { value: init.url ?? String(input) });
    return res;
  }) as typeof fetch;
}

const call = (
  fetchFn: typeof fetch,
  extra: Partial<Parameters<typeof fetchSnapshotTar>[3]> = {},
): Promise<FetchOutcome> => fetchSnapshotTar("o", "r", SHA, { fetchFn, ...extra });

describe("allow-list", () => {
  it("is exactly the two hosts the manifest CSP connect-src allows", () => {
    expect([...ALLOWED_HOSTS].sort()).toEqual(["api.github.com", "codeload.github.com"]);
  });

  it("accepts codeload and api URLs and rejects github.com and raw.githubusercontent.com", () => {
    expect(isAllowedUrl("https://codeload.github.com/o/r/tar.gz/x")).toBe(true);
    expect(isAllowedUrl("https://api.github.com/repos/o/r")).toBe(true);
    expect(isAllowedUrl("https://github.com/o/r")).toBe(false);
    expect(isAllowedUrl("https://raw.githubusercontent.com/o/r/sha/a.py")).toBe(false);
  });

  it("accepts https on those hosts only: no http, port, credentials, lookalike or sibling host", () => {
    expect(isAllowedUrl("https://codeload.github.com/o/r/tar.gz/x")).toBe(true);
    for (const bad of [
      "http://codeload.github.com/o",
      "https://codeload.github.com:8443/o",
      "https://user:pw@codeload.github.com/o",
      "https://u@codeload.github.com/o",
      "https://:p@codeload.github.com/o",
      "https://codeload.github.com.evil.com/o",
      "https://evilgithub.com/o",
      "https://render.githubusercontent.com/o",
      "https://gist.github.com/o",
      "not a url",
      "",
    ])
      expect(isAllowedUrl(bad), bad).toBe(false);
  });
});

describe("codeloadUrl", () => {
  it("builds the immutable SHA URL and refuses anything that is not owner/repo/40-hex", () => {
    expect(codeloadUrl("o", "r.js", SHA)).toBe(`https://codeload.github.com/o/r.js/tar.gz/${SHA}`);
    expect(codeloadUrl("o", "r", "main")).toBeNull();
    expect(codeloadUrl("o", "r", SHA.toUpperCase())).toBeNull();
    expect(codeloadUrl("o/x", "r", SHA)).toBeNull();
    expect(codeloadUrl("o", "r/../x", SHA)).toBeNull();
    expect(codeloadUrl("o", "..", SHA)).toBeNull();
    expect(codeloadUrl("-o", "r", SHA)).toBeNull();
    expect(codeloadUrl("o", "r?x=1", SHA)).toBeNull();
    expect(codeloadUrl("a".repeat(40), "r", SHA)).toBeNull();
  });

  it("an invalid target never reaches the network", async () => {
    let called = false;
    const spy = (async () => {
      called = true;
      return new Response("");
    }) as typeof fetch;
    expect(await fetchSnapshotTar("o", "r", "main", { fetchFn: spy })).toEqual({ kind: "invalid-target" });
    expect(called).toBe(false);
  });
});

describe("fetchSnapshotTar", () => {
  it("returns a gunzipped stream for a 200, sending no credentials and no referrer", async () => {
    let seen: RequestInit | undefined;
    const body = await gzip("TARDATA");
    const fetchFn = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      seen = init;
      const res = new Response(new Blob([body as BlobPart]), { headers: { "content-length": String(body.length) } });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
    const out = await call(fetchFn);
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(await new Response(out.tar).text()).toBe("TARDATA");
    expect(out.compressedBytes).toBe(body.length);
    expect(seen).toMatchObject({
      method: "GET",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "follow",
    });
    expect(seen?.headers).toBeUndefined();
  });

  it("never trusts an empty final URL (synthetic response) and never gunzips an allowed-but-wrong host", async () => {
    expect(await call(reply({ url: "" }))).toEqual({ kind: "off-allowlist" });
    expect(await call(reply({ url: "https://api.github.com/repos/o/r", body: new Uint8Array(4) }))).toEqual({
      kind: "unexpected-redirect",
    });
  });

  it("refuses a redirect from codeload to github.com or raw.githubusercontent.com as off-allowlist", async () => {
    for (const url of ["https://github.com/login?return_to=x", "https://raw.githubusercontent.com/o/r/sha/a.py"])
      expect(await call(reply({ url, body: new Uint8Array(4) })), url).toEqual({ kind: "off-allowlist" });
  });

  it("refuses a response whose final URL left the allow-list after a redirect, and cancels the body", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
    });
    const fetchFn = (async () => {
      const res = new Response(body);
      Object.defineProperty(res, "url", { value: "https://evil.example/o/r.tar.gz" });
      return res;
    }) as typeof fetch;
    expect(await call(fetchFn)).toEqual({ kind: "off-allowlist" });
    expect(cancelled).toBe(true);
  });

  it("maps 404 and 410 to not-found, other statuses to http-error without a URL", async () => {
    expect(await call(reply({ status: 404 }))).toEqual({ kind: "not-found" });
    expect(await call(reply({ status: 410 }))).toEqual({ kind: "not-found" });
    expect(await call(reply({ status: 500, body: new Uint8Array(1) }))).toEqual({ kind: "http-error", status: 500 });
    expect(await call(reply({ status: 403 }))).toEqual({ kind: "http-error", status: 403 });
    expect(await call(reply({ status: 403, headers: { "retry-after": "20" } }))).toEqual({
      kind: "rate-limited",
      retryAfterMs: 20_000,
    });
  });

  it("recognises rate limiting: 429 with Retry-After seconds or a date, 403 with remaining=0 and a reset epoch", async () => {
    const now = () => 1_000_000;
    expect(await call(reply({ status: 429, headers: { "retry-after": "30" } }), { now })).toEqual({
      kind: "rate-limited",
      retryAfterMs: 30_000,
    });
    expect(
      await call(reply({ status: 429, headers: { "retry-after": new Date(1_090_000).toUTCString() } }), { now }),
    ).toMatchObject({
      kind: "rate-limited",
    });
    expect(
      await call(reply({ status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1060" } }), {
        now,
      }),
    ).toEqual({
      kind: "rate-limited",
      retryAfterMs: 60_000,
    });
    expect(await call(reply({ status: 429 }))).toEqual({ kind: "rate-limited" });
  });

  it("clamps absurd or negative waits to one day and zero", async () => {
    expect(await call(reply({ status: 429, headers: { "retry-after": "99999999" } }))).toEqual({
      kind: "rate-limited",
      retryAfterMs: 86_400_000,
    });
    expect(await call(reply({ status: 429, headers: { "retry-after": "-5" } }))).toEqual({
      kind: "rate-limited",
      retryAfterMs: 0,
    });
  });

  it("cuts a VALID gzip download that streams past the compressed cap with no content-length, with a RangeError (not a gunzip error)", async () => {
    const noise = crypto.getRandomValues(new Uint8Array(65_536)); // incompressible: the gzip is about as large as the input
    const pair = (s: CompressionStream) => s as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
    const gz = new Uint8Array(
      await new Response(
        (new Response(new Blob([noise as BlobPart])).body as ReadableStream<Uint8Array>).pipeThrough(
          pair(new CompressionStream("gzip")),
        ),
      ).arrayBuffer(),
    );
    expect(gz.length).toBeGreaterThan(60_000);
    const fresh = (): typeof fetch =>
      (async (input: Parameters<typeof fetch>[0]) => {
        let at = 0;
        const chunks = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (at >= gz.length) return controller.close();
            controller.enqueue(gz.subarray(at, at + 4096));
            at += 4096;
          },
        });
        const res = new Response(chunks);
        Object.defineProperty(res, "url", { value: String(input) });
        return res;
      }) as typeof fetch;
    const out = await call(fresh(), { maxCompressedBytes: 10_000 });
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    await expect(new Response(out.tar).arrayBuffer()).rejects.toThrow(/exceeds cap/);
    // the same bytes under a generous cap decompress fully, so the failure above is the cap and not the data
    const again = await call(fresh(), { maxCompressedBytes: 1_000_000 });
    expect(again.kind).toBe("ok");
    if (again.kind !== "ok") return;
    expect((await new Response(again.tar).arrayBuffer()).byteLength).toBe(65_536);
  });

  it("cancels the body of a 404 so the connection is not held", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
    });
    const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
      const res = new Response(body, { status: 404 });
      Object.defineProperty(res, "url", { value: String(input) });
      return res;
    }) as typeof fetch;
    expect(await call(fetchFn)).toEqual({ kind: "not-found" });
    expect(cancelled).toBe(true);
  });

  it("does not trust a malformed content-length (multiple values, negative, empty) and an empty Retry-After is no hint", async () => {
    for (const bad of ["1, 2", "-5", "", "abc", "1e3"]) {
      const out = await call(reply({ headers: { "content-length": bad }, body: new Uint8Array(1) }));
      expect(out.kind, bad).toBe("ok");
      expect(out.kind === "ok" ? out.compressedBytes : "x", bad).toBeUndefined();
    }
    expect(await call(reply({ status: 429, headers: { "retry-after": "  " } }))).toEqual({ kind: "rate-limited" });
  });

  it("refuses an oversize declared download before reading it", async () => {
    const out = await call(reply({ headers: { "content-length": "500" }, body: new Uint8Array(1) }), {
      maxCompressedBytes: 100,
    });
    expect(out).toEqual({ kind: "too-large", contentLength: 500 });
  });

  it("reports a network failure and distinguishes a cancellation", async () => {
    const boom = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect(await call(boom)).toEqual({ kind: "network-error", aborted: false });
    const ctl = new AbortController();
    ctl.abort();
    expect(await call(boom, { signal: ctl.signal })).toEqual({ kind: "network-error", aborted: true });
  });

  it("no outcome carries a URL (nothing token-bearing can reach a log through it)", async () => {
    const outcomes = [
      await call(reply({ status: 404 })),
      await call(reply({ status: 429 })),
      await call(reply({ status: 500, body: new Uint8Array(1) })),
      await call(reply({ url: "https://evil.example/?token=secret" })),
    ];
    expect(JSON.stringify(outcomes)).not.toMatch(/https?:|secret|codeload/);
  });
});
