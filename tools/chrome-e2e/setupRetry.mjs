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

// Every quantifier below is bounded or consumes what it matches, so the scan is linear in the input (no nested unbounded repetition).
// A quoted value ("..", '..', or an escaped \".. \" inside a JSON string) with escapes, or a bracketed array / flat object value.
const QUOTED = String.raw`\\"(?:(?!\\").){0,2000}\\"|"(?:\\.|[^"\\]){0,2000}"|'(?:\\.|[^'\\]){0,2000}'|\[[^\]]{0,2000}\]|\{[^{}]{0,2000}\}`;
// The key may itself be quoted (JSON), optionally with escaped quotes, and whitespace may surround the separator.
const KEY_Q = String.raw`(?:\\?["'])?`;
const SEP = String.raw`\s*[:=]\s*`;
const HEADER_KEY = String.raw`(?:proxy-)?authorization|set-cookie|cookie`;
const SECRET_KEY = String.raw`(?:[\w-]{0,40}(?:token|password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key)|(?<![\w-])(?:auth|key|session(?:[_-]?id)?|credentials?))`;
const HEADER_RE = new RegExp(`(?<![\\w-])(${HEADER_KEY})(${KEY_Q}${SEP})(?:(${QUOTED})|[^\\r\\n]*)`, "gi");
const SECRET_RE = new RegExp(`(?<![A-Za-z0-9])(${SECRET_KEY})(${KEY_Q}${SEP})(?:(${QUOTED})|[^\\s&;,"'}\\]]+)`, "gi");
const PEM_RE = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----[\s\S]{0,20000}?(?:-----END [A-Z ]{0,30}PRIVATE KEY-----|$)/g;
const URL_CRED_RE = /\b([a-z][a-z0-9+.-]{0,20}:\/\/)([^\s/@:]{1,200}):([^\s/@]{1,200})@/gi;
const keepQuotes = (_match, key, sep, quoted) => {
  const q = quoted === undefined ? "" : quoted.startsWith("\\") ? '\\"' : /["']/.test(quoted[0]) ? quoted[0] : "";
  return `${key}${sep}${q}[redacted]${q}`;
};

/**
 * Remove what must not reach a report: any /home/<name> or /Users/<name> path and the given home directory, PEM private key blocks,
 * user:password@ in URLs, whole values (plain, single- or double-quoted, array, flat object, JSON, escaped-JSON, URL query) of
 * Authorization / Cookie / Set-Cookie headers and of token, password, secret, api / access / private key, auth, key, session and
 * credentials fields, Bearer / Basic credentials, and GitHub token shapes. Linear time on any input.
 */
export function redactLog(text, home) {
  let out = String(text);
  if (home) out = out.split(home).join("~");
  return out
    .replace(/(?:\/Users|\/home)\/[A-Za-z0-9_.-]+/g, "~")
    .replace(PEM_RE, "[redacted private key]")
    .replace(URL_CRED_RE, "$1$2:[redacted]@")
    .replace(HEADER_RE, keepQuotes)
    .replace(SECRET_RE, keepQuotes)
    .replace(/\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]+/gi, "$1$2[redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "[redacted]");
}
