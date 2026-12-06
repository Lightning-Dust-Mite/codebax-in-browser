// TEST-ONLY. The usages panel's shadow root is CLOSED in production, so a test cannot read `host.shadowRoot`. This records every root
// `attachShadow` makes (open or closed) so a test can read what the page itself could not. It must never be imported by production code.

const roots = new WeakMap<Element, ShadowRoot>();
let restore: (() => void) | null = null;

/** Patch `Element.prototype.attachShadow` (idempotent); call once at the top of a test file, in a happy-dom environment. */
export function captureShadowRoots(): void {
  if (restore !== null) return;
  const original = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function attachShadow(this: Element, init: ShadowRootInit): ShadowRoot {
    const root = original.call(this, init);
    roots.set(this, root);
    return root;
  };
  restore = () => {
    Element.prototype.attachShadow = original;
    restore = null;
  };
}

/** The shadow root of `host` whether it is open or closed, or null. */
export const rootOf = (host: Element | null | undefined): ShadowRoot | null =>
  host === null || host === undefined ? null : (roots.get(host) ?? host.shadowRoot ?? null);
