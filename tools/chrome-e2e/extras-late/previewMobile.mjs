// Preview screenshots: the mobile Navigate toggle and the usages bottom sheet, under emulated phone metrics and touch (390x844, DPR 2,
// Emulation.setTouchEmulationEnabled). The page is loaded AFTER the emulation is on, because the chunk offers the toggle only on a
// coarse-pointer device decided when it wires the route. Emulation, not a device: the manifest says so (emulatedTouch).

const toggleRect = `(() => {
  for (const c of document.body.children) {
    const b = c.shadowRoot && [...c.shadowRoot.querySelectorAll("button")].find((x) => x.textContent.trim() === "Navigate");
    if (b) { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  }
  return null;
})()`;

// A button of the action menu (ADR-0019) by its text, found through the CDP DOM tree: the panel's shadow root is CLOSED, so page script
// (evalPage) cannot see it. Returns the centre of the button in viewport CSS px, or null while it is not drawn.
const textOf = (n) => (n.nodeValue ?? "") + (n.children ?? []).map(textOf).join("");
const findButtons = (n, acc = []) => {
  if (n === null || typeof n !== "object") return acc;
  if (n.nodeName === "BUTTON") acc.push(n);
  for (const k of [...(n.children ?? []), ...(n.shadowRoots ?? []), ...(n.contentDocument ? [n.contentDocument] : [])])
    findButtons(k, acc);
  return acc;
};
async function menuButtonCentre(cdp, pageSession, text) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }, pageSession, 20_000);
  const b = findButtons(root).find((n) => textOf(n).trim().startsWith(text));
  if (b === undefined) return null;
  const { model } = await cdp.send("DOM.getBoxModel", { nodeId: b.nodeId }, pageSession, 20_000);
  const q = model.content;
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

export async function run(env) {
  const need = (id, reason) => {
    // Must-happen: with rows in the fixture an unreached state is a FAILED assertion, never only a NOT_VERIFIED step.
    env.assertion(`${id}-observed`, false, { reason });
    env.step(id, "NOT_VERIFIED", reason);
  };
  const happened = (id, detail) => {
    env.assertion(`${id}-observed`, true, { detail });
    env.step(id, "PASS", detail);
  };
  const { cdp, pageSession, sleep, waitFor, evalPage, domPanel, shoot, shooter, pageUrl, line } = env;
  const tap = async (p) => {
    for (const type of ["touchStart", "touchEnd"])
      await cdp.send(
        "Input.dispatchTouchEvent",
        { type, touchPoints: type === "touchStart" ? [{ x: p.x, y: p.y, id: 1 }] : [] },
        pageSession,
        20_000,
      );
  };
  try {
    await shooter.apply("mobile");
    await cdp.send("Page.navigate", { url: pageUrl }, pageSession, 20_000);
    await waitFor(
      "the fixture page under mobile emulation",
      async () =>
        (await evalPage(`location.href === ${JSON.stringify(pageUrl)} && document.readyState === "complete"`).catch(
          () => false,
        )) === true
          ? true
          : null,
      30_000,
    );
    await sleep(2000); // the bootstrap arms its intent listeners
    // A trusted intent (modifier held, pointer over the code lines) loads the chunk, exactly as on desktop.
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20, y: 20, modifiers: 1 }, pageSession, 20_000);
    await sleep(300);
    const lineRect = await evalPage(
      `(() => { const r = document.querySelector('.react-code-lines #LC${line}').getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height / 2 }; })()`,
    );
    await cdp.send(
      "Input.dispatchMouseEvent",
      { type: "mouseMoved", x: lineRect.x, y: lineRect.y, modifiers: 1 },
      pageSession,
      20_000,
    );
    const at = await waitFor(
      "the Navigate toggle",
      async () => await evalPage(toggleRect).catch(() => null),
      15_000,
    ).catch(() => null);
    if (at === null) {
      need("preview-mobile-toggle", "no Navigate toggle appeared under emulated touch within 15 s");
      return;
    }
    await shoot("navigate-toggle", { viewports: ["mobile"], keep: true });
    happened("preview-mobile-toggle", "the Navigate toggle is present under emulated touch and was captured");
    await tap(at);
    await sleep(500);
    const token = await evalPage(`(() => {
      const el = document.querySelector('.react-code-lines #LC${line}');
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const i = (n.textContent || "").indexOf("add");
        if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 3); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }
      }
      return null;
    })()`);
    if (token === null) {
      need("preview-mobile-sheet", "the token point could not be measured at the phone width");
      return;
    }
    await tap(token);
    const findUsages = await waitFor(
      "the action menu",
      async () => await menuButtonCentre(cdp, pageSession, "Find usages").catch(() => null),
      10_000,
    ).catch(() => null);
    if (findUsages === null) {
      need("preview-mobile-sheet", "a tap in Navigate mode did not open the action menu");
      return;
    }
    await shoot("navigate-menu", { viewports: ["mobile"], keep: true });
    if ((await domPanel()).rowIds.length > 0) {
      need("preview-mobile-sheet", "the usages sheet appeared after the first tap alone: the menu must come first");
      return;
    }
    await tap(findUsages);
    const rows = await waitFor(
      "the usages sheet",
      async () => ((await domPanel()).rowIds.length > 0 ? true : null),
      10_000,
    ).catch(() => null);
    if (rows === null) {
      need("preview-mobile-sheet", "a second tap on Find usages did not open the usages sheet");
      return;
    }
    await shoot("usages-sheet", { viewports: ["mobile"], keep: true });
    happened(
      "preview-mobile-sheet",
      "the action menu opened on a tap in Navigate mode (no usages yet) and the usages bottom sheet followed a tap on Find usages; both were captured",
    );
  } finally {
    await shooter.clear();
  }
}
