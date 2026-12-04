// Lookup contract between the lazy chunk and whatever transport the later task provides (CIB-27 defines only the interface).
// A request carries the page href and the token POSITION only: never a key, a path or text read from the page (threat model T2/T3).
// The one authorized exception is the shard query's `observed` field, the commit SHA the page displays: an untrusted hint that can
// only make the service worker refuse (see messages.ts). The service worker re-parses the href and resolves the commit itself.

export type LookupRequest = {
  readonly href: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
};

export type DefinitionTarget = { readonly path: string; readonly line: number; readonly start: number };

export type LookupReply =
  | { readonly ok: true; readonly target: DefinitionTarget | null }
  | { readonly ok: false; readonly reason: "unavailable" | "refused" };

export interface LookupClient {
  /** May reject or never settle (closed port, killed worker). The caller maps both to `unavailable`, never to an answer. */
  lookup(request: LookupRequest): Promise<LookupReply>;
}

/** Placeholder until the transport exists: every lookup is `unavailable`. */
export const unavailableClient: LookupClient = {
  lookup: () => Promise.resolve({ ok: false, reason: "unavailable" }),
};
