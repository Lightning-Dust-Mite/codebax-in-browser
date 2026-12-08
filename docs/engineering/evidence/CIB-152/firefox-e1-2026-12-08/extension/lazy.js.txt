// E1 stand-in for lazy.js: an ES module loaded by dynamic import() from the content script, using the bare `chrome.` form.
export const lazyLoaded = true;
export function sendBare(m) {
  return chrome.runtime.sendMessage(m);
}
