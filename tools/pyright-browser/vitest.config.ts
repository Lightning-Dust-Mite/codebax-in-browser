import { defineConfig } from "vitest/config";

// The CLI tests spawn node; under a parallel workspace run process start can take many seconds.
export default defineConfig({ test: { testTimeout: 60_000 } });
