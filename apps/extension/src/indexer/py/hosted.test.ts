import { describe, it } from "vitest";

// Seam for the hosted real-Chrome job. These need a real Worker, the built extension and the real MV3 CSP, none of which a unit test
// has. They are NOT_RUN here: `it.todo` is reported as todo, never as a pass. Each names the claim it must prove.
describe("Python worker in a real browser (NOT_RUN: follow-up for the hosted real-Chrome job)", () => {
  it.todo("creates the Python worker from a packaged extension file under the real MV3 CSP, with no CSP violation");
  it.todo("the worker issues no network request while indexing (CDP network capture)");
  it.todo("cancel terminates a running index and the cancel-ack is observed within 250 ms (p95 over N runs)");
  it.todo("a reply queued by a terminated worker is never published");
  it.todo("a transferred snapshot buffer is detached in the offscreen document and accepted by the worker");
  it.todo("the Pyright bundle is absent from the offscreen chunk and present only in the worker chunk");
});
