// The ONE navigation sink of the lazy chunk (CIB-27, ADR-0009 T-L3). It is the only file allowed to navigate the page, and only with
// the single hard load below. The caller is navigate.ts `commit`, which has already re-checked the page identity, built the URL from
// the verified commit and consumed the one-use capability; this file is the last, independent line: it accepts nothing but a
// same-origin permalink at a full commit SHA in the repository the page is showing, and throws otherwise (the controller then reports
// "may not have completed", never a clean success). A hard load, not a soft navigation: the next page starts with fresh embedded data,
// so the page hint is never stale there.
//
// Keep the call below exactly as written and pass this function by reference: the lint gate admits one call of this exact shape.

const PERMALINK = /^\/([^/?#\\]+)\/([^/?#\\]+)\/blob\/[0-9a-f]{40}\/[^?#\\]+#L[1-9]\d{0,6}$/;

/**
 * A path this file will not hand to a page load: an empty, `.` or `..` segment (the load would normalise it into another
 * repository or ref), an encoded dot, separator, percent or NUL (%2e, %2f, %5c, %25, %00 in any case), a `..;` segment (servlet-style traversal), a backslash, or a control character or DEL.
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const UNSAFE = /(?:^|\/)\.{1,2}(?:\/|#|$)|\/\/|\/\.\.;|%(?:2[ef]|5c|25|00)|\\|[\u0000-\u001f\u007f]/i;

/** `owner/repo` (lower-cased) of a permalink, or of the page path; null when it is not at least `/owner/repo`. */
const repoOf = (path: string): string | null => {
  const parts = path.split("/");
  return parts.length > 2 && parts[0] === "" && parts[1] !== "" && parts[2] !== ""
    ? `${parts[1]}/${parts[2]}`.toLowerCase()
    : null;
};

export function assignSink(url: string): void {
  const match = typeof url === "string" ? PERMALINK.exec(url) : null;
  const page = repoOf(location.pathname);
  if (match === null || UNSAFE.test(url) || page === null || repoOf(url) !== page) throw new Error("refused");
  location.assign(url);
}
