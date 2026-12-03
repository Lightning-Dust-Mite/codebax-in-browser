// Published file names of the Python worker (ADR-0010). Shared by the worker entrypoint, the build gates and their tests so a path
// cannot drift between the file that is loaded and the lint that pins it. Constants only, no imports: safe in any bundle.

/** The classic worker script built from `entrypoints/pyWorker.ts`, at the root of the build output. */
export const PY_WORKER_FILE = "pyWorker.js";

/**
 * The two packaged engine files the worker loads with exactly one `importScripts` call, in this order, as root-relative URLs.
 * They are copied into the build only when the engine is requested (ADR-0010 decision 3); an engine-less build does not hold them.
 */
export const PY_ENGINE_URLS = ["/pyright/codebaxEngine.js", "/pyright/typeshed-stdlib.js"] as const;

/** The same two files as published paths (no leading slash), as they appear in the build output listing. */
export const PY_ENGINE_FILES = ["pyright/codebaxEngine.js", "pyright/typeshed-stdlib.js"] as const;

/**
 * Wall-clock budget of one Python job in the offscreen document (ADR-0010 decision 7, Proposed value). It sits inside the service-worker
 * client's default request timeout (`DEFAULTS.timeoutMs`, 120 000 ms, not overridden in production), so the driver's own deadline
 * (terminate the worker, answer `analyzer-error`) fires before the client gives up on the request.
 */
export const PY_JOB_TIMEOUT_MS = 100_000;
