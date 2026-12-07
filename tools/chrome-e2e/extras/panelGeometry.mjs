// CIB-88: where is the message surface on screen? The live run found the usages panel and the indexing view appended static at the END
// of the document (y=1102 against a 778 px viewport): present, but below the fold. This extra makes the page long (a spacer in front of
// the extension's host) and, at 1280x800, 820x1180 and 390x844, requires the panel's HOST element (a closed shadow root hides what is
// inside; the host's own rect is the visible rect) to be position:fixed, inside the viewport and anchored at the bottom of it, with the page
// scrolled to the top. Emulated viewports only (the same ones the preview screenshots use); no device claim.

export const VIEWPORT_NAMES = ["desktop", "tablet", "mobile"];

/** Problems with a host rect (CSS px, from getBoundingClientRect) and computed position in a viewport; an empty list is a pass. */
export function judgeGeometry({ rect, position, viewport }) {
  const problems = [];
  if (rect === null || typeof rect !== "object") return ["no host element was found"];
  if (position !== "fixed") problems.push(`position is ${position}, not fixed`);
  if (!(rect.width > 0 && rect.height > 0)) problems.push("the host has no size");
  if (rect.top < 0 || rect.left < 0) problems.push(`starts outside the viewport (top ${rect.top}, left ${rect.left})`);
  if (rect.bottom > viewport.height + 0.5)
    problems.push(`ends below the fold (bottom ${rect.bottom} > ${viewport.height})`);
  if (rect.right > viewport.width + 0.5)
    problems.push(`ends right of the viewport (right ${rect.right} > ${viewport.width})`);
  if (rect.bottom < viewport.height - 48)
    problems.push(`is not anchored at the bottom (bottom ${rect.bottom} of ${viewport.height})`);
  return problems;
}

const readHost = `(() => {
  const hosts = [...document.body.children].filter((c) => c.tagName === "DIV" && c.attributes.length === 0);
  const h = hosts[hosts.length - 1];
  if (!h) return null;
  const r = h.getBoundingClientRect();
  return {
    rect: { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    position: getComputedStyle(h).position,
    scrollY: window.scrollY,
    pageHeight: document.documentElement.scrollHeight,
    viewport: { width: innerWidth, height: innerHeight },
  };
})()`;

export async function run(env) {
  const { cdp, pageSession, sleep, evalPage, domPanel, shooter } = env;
  const panel = await domPanel();
  if (!panel.usages) {
    env.assertion("panel-geometry-observed", false, { reason: "no usages panel is open to measure" });
    env.step("panel-geometry", "NOT_VERIFIED", "no usages panel is open to measure");
    return;
  }
  // A long page: a spacer between the page and the extension's host, so a static host would sit far below the first screen.
  await evalPage(`(() => {
    const s = document.createElement("div");
    s.id = "cib-geometry-spacer";
    s.style.height = "4000px";
    const hosts = [...document.body.children].filter((c) => c.tagName === "DIV" && c.attributes.length === 0);
    document.body.insertBefore(s, hosts[0] ?? null);
  })()`);
  const results = [];
  try {
    for (const name of VIEWPORT_NAMES) {
      await shooter.apply(name);
      await sleep(400);
      await evalPage("window.scrollTo(0, 0)");
      await sleep(200);
      const seen = await evalPage(readHost).catch(() => null);
      const problems =
        seen === null
          ? ["no host element was found"]
          : judgeGeometry({ rect: seen.rect, position: seen.position, viewport: seen.viewport });
      if (seen !== null && !(seen.pageHeight > seen.viewport.height * 3))
        problems.push("the page is not long enough to prove the point");
      results.push({ viewport: name, seen, problems });
      env.assertion(`panel-host-inside-viewport-${name}`, problems.length === 0, { viewport: name, seen, problems });
    }
  } finally {
    await evalPage(`document.getElementById("cib-geometry-spacer")?.remove()`).catch(() => undefined);
    await shooter.apply("desktop").catch(() => undefined);
    await cdp
      .send("Runtime.evaluate", { expression: "window.scrollTo(0, 0)" }, pageSession, 20_000)
      .catch(() => undefined);
  }
  env.evidence.informational.panelGeometry = results;
  env.step(
    "panel-geometry",
    results.every((r) => r.problems.length === 0) ? "PASS" : "FAIL",
    results.map((r) => `${r.viewport}: ${r.problems.length === 0 ? "ok" : r.problems.join("; ")}`).join(" | "),
  );
}
