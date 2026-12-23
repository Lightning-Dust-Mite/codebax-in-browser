// Readiness-marker protocol for a test child that announces "ready" by writing a file (CIB-42 signal test). Pure: every dependency is
// injected, so the delayed-write, partial-write, child-exit and timeout paths are provable with deterministic fakes and no real signals,
// files or processes.
//
// Why a protocol: a bare "the file exists" check can see the file after it was created but before its content was written, so a
// zero-length or partial read passed the existence check and then failed a later assertion, before the test signalled its child and
// ahead of any cleanup, leaving the interval child running.
//
// Writer side: publish the record atomically (write a temporary file, then rename it onto the marker path) as `<absolute path>\n`.
// Reader side: accept only a complete record, which is exactly one absolute path followed by a newline.

import path from "node:path";

/** Parses marker text. Returns { ok: true, value } for a complete record, else { ok: false, reason } with reason one of
 * not-text | empty | incomplete | malformed | relative. An empty or newline-less text is never complete. */
export function parseMarker(text) {
  if (typeof text !== "string") return { ok: false, reason: "not-text" };
  if (text.length === 0) return { ok: false, reason: "empty" };
  if (!text.endsWith("\n")) return { ok: false, reason: "incomplete" };
  const body = text.slice(0, -1);
  if (body.length === 0 || body.includes("\n") || body.includes("\r") || body.includes("\0"))
    return { ok: false, reason: "malformed" };
  if (!path.isAbsolute(body)) return { ok: false, reason: "relative" };
  return { ok: true, value: body };
}

/**
 * Waits, bounded, for a complete marker. Injected: `read()` returns the marker text, or undefined while the file does not exist (it may
 * throw for any other failure); `childExit()` returns null while the child runs, else a description of its exit; `now()` and `sleep(ms)`
 * are a clock. Returns { ok: true, value } or { ok: false, reason, last, exit?, error? } with reason one of
 * timeout | child-exited | read-error, and `last` the most recent reason the marker was not usable (absent or a parseMarker reason).
 * The child's exit state is sampled BEFORE each read, so a marker the child wrote just before exiting is still accepted, and a child
 * that exited without a complete marker is reported at once instead of after the timeout.
 */
export async function awaitMarker({ read, childExit, now, sleep, timeoutMs = 10_000, pollMs = 25 }) {
  const deadline = now() + timeoutMs;
  let last = "absent";
  for (;;) {
    const exit = childExit();
    let text;
    try {
      text = read();
    } catch (error) {
      return { ok: false, reason: "read-error", last, error: String(error?.message ?? error) };
    }
    if (text !== undefined) {
      const parsed = parseMarker(text);
      if (parsed.ok) return { ok: true, value: parsed.value };
      last = parsed.reason;
    } else {
      last = "absent";
    }
    if (exit !== null) return { ok: false, reason: "child-exited", last, exit };
    if (now() >= deadline) return { ok: false, reason: "timeout", last };
    await sleep(pollMs);
  }
}
