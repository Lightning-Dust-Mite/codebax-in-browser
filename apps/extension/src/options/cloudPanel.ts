// Options-page Cloud panel (CIB-228, FLEET-RFR-01): local by default; Cloud is on only after an explicit click that is granted the
// optional host permission, and signing in is a second explicit click. This module never names an extension global and performs no network
// request and runs no timer: the opt-in object and `send` (the options page's one message call, answered by the service worker, which does the
// network work) are injected, and the user presses "Check sign-in". Every field is rendered with textContent only, and the approval address
// is text, never a link. Mounted by entrypoints/options/main.ts only when the build has a configured Cloud API origin, so the default build
// mounts nothing.

import { type CloudReply, type CloudRequestKind, parseCloudReply } from "./cloudWire";

// The opt-in object is typed structurally on purpose: src/cloud/cloudOptIn.imports.test.ts bans every import of that module from shipped
// files until the wiring decision, and createCloudOptIn() satisfies this shape.
export interface CloudOptInPort {
  isEnabled(): Promise<boolean>;
  enable(): Promise<{ ok: true } | { ok: false; reason: "denied" | "error" }>;
  disable(onSignedOut: () => Promise<void>): Promise<void>;
}

export const CLOUD_OFF_TEXT = "Cloud is off. Everything stays on this device.";
export const CLOUD_ON_TEXT = "Cloud is on. You can turn it off at any time.";
const DENIED_TEXT = "Permission was not granted, so Cloud stays off.";
const FAILED_TEXT = "Cloud could not be changed. It stays as it was.";
const NOTES: Record<string, string> = {
  denied: "Sign-in was declined.",
  expired: "The sign-in code expired. Start again.",
  "try-later": "The service asked to try again in a moment.",
  error: "Sign-in could not be completed.",
};

export interface CloudPanelDeps {
  optIn: CloudOptInPort;
  /** The options page's single extension message call (entrypoints/options/main.ts); resolves to the worker's raw reply. */
  send: (message: unknown) => Promise<unknown>;
}

export interface CloudPanel {
  node: HTMLElement;
  /** Settles once the first state has been read and rendered. */
  ready: Promise<void>;
}

type Pending = Extract<CloudReply, { state: "pending" }>;
/** What the sign-in area shows while Cloud is on; `retry` carries the words for a finished or failed attempt. */
type SignIn = { state: "signed-out" | "signed-in" } | Pending | { state: "retry"; note: string };
type Screen = { enabled: boolean; signIn?: SignIn; note?: string };

export function cloudPanel(doc: Document, deps: CloudPanelDeps): CloudPanel {
  const node = doc.createElement("section");
  let busy = false;

  const ask = async (kind: CloudRequestKind): Promise<CloudReply | null> =>
    parseCloudReply(await deps.send({ kind, v: 1 }).catch(() => null));

  const screenOf = (r: CloudReply | null): Screen => {
    if (r === null || !r.ok) return { enabled: true, signIn: { state: "retry", note: NOTES["error"] as string } };
    if (r.state === "off") return { enabled: false };
    if (r.state === "pending") return { enabled: true, signIn: r };
    if (r.state === "signed-in" || r.state === "signed-out") return { enabled: true, signIn: { state: r.state } };
    return { enabled: true, signIn: { state: "retry", note: NOTES[r.state] as string } };
  };

  const text = (value: string): HTMLElement => {
    const p = doc.createElement("p");
    p.textContent = value;
    return p;
  };
  const button = (label: string, work: () => Promise<Screen>): HTMLElement => {
    const b = doc.createElement("button");
    b.type = "button";
    b.disabled = busy;
    b.textContent = label;
    b.addEventListener("click", () => void act(work));
    return b;
  };
  const request = (kind: CloudRequestKind) => async (): Promise<Screen> => screenOf(await ask(kind));

  const render = ({ enabled, signIn, note }: Screen): void => {
    const children: HTMLElement[] = [text(enabled ? CLOUD_ON_TEXT : CLOUD_OFF_TEXT)];
    if (note !== undefined) children.push(text(note));
    if (!enabled) children.push(button("Turn on Cloud", () => change(false)));
    else {
      if (signIn?.state === "signed-in") children.push(text("Signed in."));
      else if (signIn?.state === "pending")
        children.push(
          text(`Your code: ${signIn.userCode}`),
          text(`Approve it at ${signIn.verifyUrl}`),
          text(`Expires ${new Date(signIn.expiresAtSec * 1000).toLocaleTimeString()}`),
          button("Check sign-in", request("cloudCheck")),
          button("Cancel", request("cloudSignOut")),
        );
      else {
        if (signIn?.state === "retry") children.push(text(signIn.note));
        children.push(button("Sign in", request("cloudSignIn")));
      }
      children.push(button("Turn off Cloud", () => change(true)));
    }
    node.replaceChildren(...children);
  };

  // One request at a time. `busy` is cleared before the render: render reads it, and a button built while busy would stay disabled for good.
  const act = async (work: () => Promise<Screen>): Promise<void> => {
    if (busy) return;
    busy = true;
    let screen: Screen;
    try {
      screen = await work();
    } finally {
      busy = false;
    }
    render(screen);
  };

  const change = async (wasEnabled: boolean): Promise<Screen> => {
    try {
      if (wasEnabled) {
        // Signed out while Cloud is still on, so the worker can revoke the session at the server; only when that failed is it retried from the
        // opt-in's own sign-out step, which runs after the permission is gone and can then only clear the token on this device.
        const out = await ask("cloudSignOut");
        const done = out?.ok === true && out.state === "signed-out";
        await deps.optIn.disable(async () => {
          if (!done) await ask("cloudSignOut");
        });
        return { enabled: await deps.optIn.isEnabled() };
      }
      const result = await deps.optIn.enable();
      if (!result.ok) return { enabled: false, note: result.reason === "denied" ? DENIED_TEXT : FAILED_TEXT };
      return { enabled: await deps.optIn.isEnabled() };
    } catch {
      return { enabled: await deps.optIn.isEnabled().catch(() => false), note: FAILED_TEXT };
    }
  };

  // With Cloud on, one status read on load shows a sign-in that was started earlier; the user presses the buttons after that.
  const ready = deps.optIn
    .isEnabled()
    .catch(() => false)
    .then(async (enabled) => render(enabled ? screenOf(await ask("cloudCheck")) : { enabled }));
  return { node, ready };
}
