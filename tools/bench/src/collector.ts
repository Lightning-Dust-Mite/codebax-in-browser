import http from "node:http";
import type { AddressInfo } from "node:net";

export interface CollectedEvent {
  readonly tMs: number;
  readonly name: string;
  readonly cycle: number;
  readonly params: Readonly<Record<string, string>>;
}

/** Handler for one event name. The HTTP reply is sent only AFTER the returned promise settles, so the sender cannot proceed early. */
export type EventHandler = (ev: CollectedEvent) => undefined | string | Promise<undefined | string>;

export interface CollectorOptions {
  readonly handlers: Readonly<Record<string, EventHandler>>;
  /** JSON served at /config. */
  readonly config: unknown;
  readonly now: () => number;
  /** Events not worth recording (e.g. frequent polls). */
  readonly unrecorded?: readonly string[];
  /** Called when a handler throws, so the runner can stop instead of idling until its timeout. */
  readonly onError?: (name: string, error: unknown) => void;
}

export interface Collector {
  readonly port: number;
  readonly events: readonly CollectedEvent[];
  /** Errors thrown by handlers; the event is still answered with HTTP 500 so the sender sees the failure. */
  readonly handlerErrors: readonly { name: string; error: unknown }[];
  close(): Promise<void>;
}

/** Loopback-only collector on an ephemeral port. */
export async function startCollector(opts: CollectorOptions): Promise<Collector> {
  const events: CollectedEvent[] = [];
  const handlerErrors: { name: string; error: unknown }[] = [];
  const origin = opts.now();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/config") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(opts.config));
      return;
    }
    if (url.pathname !== "/ev") {
      res.statusCode = 404;
      res.end("not found");
      return;
    }
    const name = url.searchParams.get("name") ?? "";
    const params: Record<string, string> = {};
    for (const [k, v] of url.searchParams) if (k !== "name" && k !== "i") params[k] = v;
    const ev: CollectedEvent = {
      tMs: opts.now() - origin,
      name,
      cycle: Number(url.searchParams.get("i") ?? 0),
      params,
    };
    if (!opts.unrecorded?.includes(name)) events.push(ev);
    const handler = opts.handlers[name];
    void (async () => {
      try {
        const reply = handler ? await handler(ev) : undefined;
        res.end(typeof reply === "string" ? reply : "ok");
      } catch (error) {
        handlerErrors.push({ name, error });
        opts.onError?.(name, error);
        res.statusCode = 500;
        res.end("handler error");
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    const onErr = (e: Error): void => reject(e);
    server.once("error", onErr);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onErr);
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("collector did not bind a TCP port");
  const port = (addr as AddressInfo).port;
  return {
    port,
    events,
    handlerErrors,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
