import { parseGithubUrl } from "../src/route";

// Dormant bootstrap (ADR-0002 decision 1): on anything but a supported file view it does nothing, makes no requests and
// loads no analyzer. Later tasks add a lazy chunk loaded on first modifier/hover intent.
export default defineContentScript({
  matches: ["https://github.com/*"],
  runAt: "document_idle",
  main() {
    if (parseGithubUrl(location.href) === null) return;
  },
});
