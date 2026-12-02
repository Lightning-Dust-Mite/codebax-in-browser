/** Minimal typings for the few chrome.* APIs the probe uses (avoids a heavy @types/chrome dependency). */
declare namespace chrome {
  namespace runtime {
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    function getPlatformInfo(): Promise<unknown>;
    const onInstalled: { addListener(cb: () => void | Promise<void>): void };
    const onMessage: {
      addListener(
        cb: (
          m: { type: string; [k: string]: unknown },
          sender: unknown,
          reply: (r?: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  }
  namespace alarms {
    function create(name: string, info: { delayInMinutes: number }): void;
    const onAlarm: { addListener(cb: () => void | Promise<void>): void };
  }
  namespace offscreen {
    function createDocument(p: { url: string; reasons: string[]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
  }
  namespace storage {
    const session: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  }
}
