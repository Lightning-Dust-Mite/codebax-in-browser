// Pure click-gesture classification (CIB-25, ux-spec 1.2 / 5.5). Decision only: it neither reads the page nor acts. NOT WIRED.

/** The minimal slice of a MouseEvent the decision reads. */
export interface GestureEvent {
  readonly isTrusted: boolean;
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly defaultPrevented: boolean;
}

/** A frozen copy of the gesture fields, read once. A throwing getter throws: the callers wrap this in their own try. */
export const freezeGesture = (e: GestureEvent): GestureEvent =>
  Object.freeze({
    isTrusted: e.isTrusted,
    button: e.button,
    metaKey: e.metaKey,
    ctrlKey: e.ctrlKey,
    altKey: e.altKey,
    shiftKey: e.shiftKey,
    defaultPrevented: e.defaultPrevented,
  });

export type Gesture = "definition" | "usages";

/**
 * "definition": primary button with Cmd (mac) or Ctrl (elsewhere) and no other modifier.
 * "usages": primary button with Alt and no other modifier. CANDIDATE gesture (ux-spec Q-4: approved as experimental; conflicts with
 * OS or browser gestures are NOT_VERIFIED and the binding is replaceable after the device protocol D-9).
 * null for everything else (including a null or non-object event and a non-boolean `isMac`, never a throw), and always for an untrusted (synthetic) or already-handled event. Strict `=== true`/`=== 0` checks so a
 * malformed object never matches.
 */
export function classifyGesture(e: GestureEvent, isMac: boolean): Gesture | null {
  if (typeof e !== "object" || e === null || (isMac !== true && isMac !== false)) return null;
  if (e.isTrusted !== true || e.defaultPrevented !== false || e.button !== 0) return null;
  if (e.shiftKey !== false) return null;
  if (e.altKey === true) return e.metaKey === false && e.ctrlKey === false ? "usages" : null;
  if (e.altKey !== false) return null;
  const primary = isMac ? e.metaKey : e.ctrlKey;
  const other = isMac ? e.ctrlKey : e.metaKey;
  return primary === true && other === false ? "definition" : null;
}

/**
 * A plain activation of a usages row: a trusted, not-yet-handled primary click or Enter with NO modifier. It is not a definition
 * gesture and never classifies as one; only navigate.ts `mint` with `via: "row"` accepts it. Strict `=== true`/`=== false` checks.
 */
export function isPlainActivation(e: GestureEvent): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    e.isTrusted === true &&
    e.defaultPrevented === false &&
    e.button === 0 &&
    e.metaKey === false &&
    e.ctrlKey === false &&
    e.altKey === false &&
    e.shiftKey === false
  );
}
