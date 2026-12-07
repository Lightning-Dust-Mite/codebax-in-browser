// One event-loop turn (CIB-154): resolves in a later macrotask, so a message that was already queued (the offscreen `cancel`) is
// dispatched before the caller continues. A MessageChannel is used rather than `setTimeout(0)`: it is not clamped to 4 ms after
// nesting and is not throttled in a hidden document. Same pattern as `yieldToEventLoop` in src/tar.ts, which lives in the loader
// zone and cannot be imported from the analyzer zone.
export function yieldTurn(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });
}
