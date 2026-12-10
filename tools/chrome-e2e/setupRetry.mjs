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

// A quoted value ("..", '..', or an escaped \".. \" inside a JSON string) with escapes; or, failing that, a bare value.
const QUOTED = String.raw`\\"(?:(?!\\").)*\\"|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`;
// The key may itself be quoted (JSON), optionally with escaped quotes, and whitespace may surround the separator.
const KEY_Q = String.raw`(?:\\?["'])?`;
const SEP = String.raw`\s*[:=]\s*`;
const HEADER_KEY = String.raw`(?:proxy-)?authorization|set-cookie|cookie`;
const SECRET_KEY = String.raw`[\w-]*(?:token|password|passwd|secret|api[_-]?key|private[_-]?key)`;
const HEADER_RE = new RegExp(`(?<![\\w-])(${HEADER_KEY})(${KEY_Q}${SEP})(?:(${QUOTED})|[^\\r\\n]*)`, "gi");
const SECRET_RE = new RegExp(`(?<![A-Za-z0-9])(${SECRET_KEY})(${KEY_Q}${SEP})(?:(${QUOTED})|[^\\s&;,"'}\\]]+)`, "gi");
const keepQuotes = (_match, key, sep, quoted) => {
  const q = quoted === undefined ? "" : quoted.startsWith("\\") ? '\\"' : quoted[0];
  return `${key}${sep}${q}[redacted]${q}`;
};

/**
 * Remove what must not reach a report: any /home/<name> or /Users/<name> path and the given home directory, whole values (plain,
 * single- or double-quoted, JSON, escaped-JSON, URL query) of Authorization / Cookie / Set-Cookie headers and of token, password,
 * secret, api key and private key fields, Bearer / Basic credentials, and GitHub token shapes.
 */
export function redactLog(text, home) {
  let out = String(text);
  if (home) out = out.split(home).join("~");
  return out
    .replace(/(?:\/Users|\/home)\/[A-Za-z0-9_.-]+/g, "~")
    .replace(HEADER_RE, keepQuotes)
    .replace(SECRET_RE, keepQuotes)
    .replace(/\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]+/gi, "$1$2[redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{8,}/g, "[redacted]");
}
