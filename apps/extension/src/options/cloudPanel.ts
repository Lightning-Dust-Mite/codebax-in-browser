// Options-page Cloud opt-in panel (CIB-228, FLEET-RFR-01): local by default; Cloud is on only after an explicit click that is granted the
// optional host permission. This module never names an extension global and performs no network request: the opt-in object and the
// sign-out are injected. It renders every field with textContent only. Mounted by entrypoints/options/main.ts only when the build has a
// configured Cloud API origin (none is confirmed yet, so the default build mounts nothing).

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

export interface CloudPanelDeps {
  optIn: CloudOptInPort;
  /** Drops the stored session token; called by "Turn off Cloud" after the permission is removed. */
  signOut: () => Promise<void>;
}

export interface CloudPanel {
  node: HTMLElement;
  /** Settles once the first state has been read and rendered. */
  ready: Promise<void>;
}

export function cloudPanel(doc: Document, deps: CloudPanelDeps): CloudPanel {
  const node = doc.createElement("section");
  let busy = false;

  const render = (enabled: boolean, note?: string): void => {
    const status = doc.createElement("p");
    status.textContent = enabled ? CLOUD_ON_TEXT : CLOUD_OFF_TEXT;
    const button = doc.createElement("button");
    button.type = "button";
    button.disabled = busy;
    button.textContent = enabled ? "Turn off Cloud" : "Turn on Cloud";
    button.addEventListener("click", () => void change(enabled));
    const children: HTMLElement[] = [status];
    if (note !== undefined) {
      const p = doc.createElement("p");
      p.textContent = note;
      children.push(p);
    }
    children.push(button);
    node.replaceChildren(...children);
  };

  const next = async (wasEnabled: boolean): Promise<{ enabled: boolean; note?: string }> => {
    try {
      if (wasEnabled) {
        await deps.optIn.disable(deps.signOut);
        return { enabled: await deps.optIn.isEnabled() };
      }
      const result = await deps.optIn.enable();
      if (!result.ok) return { enabled: false, note: result.reason === "denied" ? DENIED_TEXT : FAILED_TEXT };
      return { enabled: await deps.optIn.isEnabled() };
    } catch {
      return { enabled: await deps.optIn.isEnabled().catch(() => false), note: FAILED_TEXT };
    }
  };

  // `busy` is cleared before the final render: render reads it, and a button built while busy would stay disabled for good.
  const change = async (wasEnabled: boolean): Promise<void> => {
    if (busy) return;
    busy = true;
    const state = await next(wasEnabled);
    busy = false;
    render(state.enabled, state.note);
  };

  const ready = deps.optIn
    .isEnabled()
    .catch(() => false)
    .then((enabled) => render(enabled));
  return { node, ready };
}
