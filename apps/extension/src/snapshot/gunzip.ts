// Bounded gunzip (threat model T1/T7, CIB-26): turns an in-memory `.tar.gz` into a byte stream that fails closed.
//
// Uses the platform `DecompressionStream("gzip")` (browser and Node 18+), no dependency. The output is counted chunk by chunk
// and the stream is errored the moment a cap is crossed, so a decompression bomb is never inflated past the cap and the memory
// held at any time is one chunk plus the consumer's own buffers. The reason a stream was stopped is reported out of band (the
// consumer only sees "the stream errored"), so the caller can tell a bomb from a corrupt archive.

export type GunzipLimits = {
  /** Absolute cap on inflated bytes. */
  maxOutputBytes: number;
  /** Cap on inflated bytes per compressed byte: a few KiB of zeros inflate to gigabytes (ratio > 1000). */
  maxRatio: number;
  /** Output allowed regardless of ratio, so tiny legitimate archives (which are mostly zero padding) are not refused. */
  ratioGraceBytes: number;
};

export const DEFAULT_GUNZIP_LIMITS: GunzipLimits = {
  maxOutputBytes: 256 * 1024 * 1024,
  maxRatio: 200,
  ratioGraceBytes: 4 * 1024 * 1024,
};

export type GunzipTrip = "output-cap" | "ratio" | "cancelled";

export type BoundedGunzip = {
  stream: ReadableStream<Uint8Array>;
  /** Why the stream was stopped by this module, or null (not stopped by a cap/cancel: it ended or the input is corrupt). */
  tripped(): GunzipTrip | null;
  /** Inflated bytes delivered so far. */
  inflatedBytes(): number;
};

const FEED_CHUNK = 64 * 1024;

/** The input as a pull-based stream, so the decompressor is fed only as fast as the consumer reads. */
function feed(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(at, at + FEED_CHUNK));
      at += FEED_CHUNK;
    },
  });
}

export function gunzipBounded(
  gz: Uint8Array,
  limits: GunzipLimits = DEFAULT_GUNZIP_LIMITS,
  cancel?: { isCancellationRequested(): boolean },
): BoundedGunzip {
  const cap = Math.min(limits.maxOutputBytes, Math.max(limits.ratioGraceBytes, gz.length * limits.maxRatio));
  const ratioIsBinding = cap < limits.maxOutputBytes;
  // The DOM lib types the writable side as BufferSource; bytes are all we ever pass, so the pair is narrowed explicitly.
  const gunzip = new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const reader = feed(gz).pipeThrough(gunzip).getReader();
  let trip: GunzipTrip | null = null;
  let inflated = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (trip === "ratio" || trip === "output-cap") {
        controller.error(new Error(trip));
        return;
      }
      if (cancel?.isCancellationRequested()) {
        trip = "cancelled";
        void reader.cancel().catch(() => undefined);
        controller.error(new Error("cancelled"));
        return;
      }
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        controller.error(error); // truncated or malformed gzip
        return;
      }
      if (next.done) {
        controller.close();
        return;
      }
      const room = cap - inflated;
      if (next.value.length > room) {
        // Deliver exactly up to the cap (so what precedes it is still usable), then fail on the next pull: erroring now would
        // discard the queued bytes.
        inflated = cap;
        trip = ratioIsBinding ? "ratio" : "output-cap";
        void reader.cancel().catch(() => undefined);
        controller.enqueue(next.value.subarray(0, room));
        return;
      }
      inflated += next.value.length;
      controller.enqueue(next.value);
    },
    cancel() {
      return reader.cancel().catch(() => undefined);
    },
  });
  return { stream, tripped: () => trip, inflatedBytes: () => inflated };
}
