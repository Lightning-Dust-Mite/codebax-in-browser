// Small helpers of the tierATiming.mjs setup (CIB-26): a bounded retry of the attach / getManifest step, and a redacted tail of Chrome's
// stderr so a failed start explains itself in raw.json and the job log. Pure; no browser here.

/**
 * Run `fn(attempt)` up to `tries` times, waiting `waitMs` between attempts (never after the last). Returns the first result. When every
 * attempt failed, throws an Error whose message names the attempt count and the last error and whose `attempts` lists every message.
 */
export async function withRetry(fn, { tries = 3, waitMs = 1000, sleep, onFailure } = {}) {
  if (!Number.isInteger(tries) || tries < 1) throw new Error("tries must be a positive integer");
  const attempts = [];
  for (let i = 0; i < tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      attempts.push(message);
      onFailure?.(i, message);
      if (i < tries - 1) await sleep(waitMs);
    }
  }
  const err = new Error(`failed after ${tries} attempts: ${attempts.at(-1)}`);
  err.attempts = attempts;
  throw err;
}

/** A rolling buffer that keeps the last `maxChars` characters pushed. */
export function createTail(maxChars = 4000) {
  let text = "";
  return {
    push(chunk) {
      text = (text + String(chunk)).slice(-maxChars);
    },
    text: () => text,
  };
}

/**
 * Remove what must not reach a report: the home directory, whole credential values after Authorization / Cookie / Set-Cookie headers,
 * Bearer / Basic / token credentials, `token=` style assignments, and GitHub token shapes.
 */
export function redactLog(text, home) {
  let out = String(text);
  if (home) out = out.split(home).join("~");
  return out
    .replace(/\b((?:proxy-)?authorization|set-cookie|cookie)(\s*[:=]\s*)[^\r\n]*/gi, "$1$2[redacted]")
    .replace(/\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]+/gi, "$1$2[redacted]")
    .replace(
      /\b((?:access_|auth_|api_?|refresh_)?token|password|passwd|secret|api[_-]?key)(\s*[:=]\s*)[^\s&;,'"]+/gi,
      "$1$2[redacted]",
    )
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "[redacted]");
}
