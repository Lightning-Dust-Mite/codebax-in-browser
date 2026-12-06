// Preview screenshot: the Back chip. A usages row in the SAME file is an in-page jump (scroll + Back chip); a row in another file is a page
// load, which an extra must not cause. So only a row whose text names the current file is clicked: a real trusted click on the real row.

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
  const { cdp, pageSession, sleep, waitFor, press, uiState, domPanel, shoot, fixtureFile, evalPage } = env;
  const panel = await domPanel();
  if (!panel.usages || panel.rowIds.length === 0) {
    need("preview-back-chip", "no usages rows are present to click");
    return;
  }
  let target = null;
  for (const nodeId of panel.rowIds) {
    const html = await cdp.send("DOM.getOuterHTML", { nodeId }, pageSession, 20_000).catch(() => null);
    const text = (html?.outerHTML ?? "").replace(/<[^>]*>/g, " ");
    if (text.includes(fixtureFile)) {
      target = nodeId;
      break;
    }
  }
  if (target === null) {
    need("preview-back-chip", `no usages row names ${fixtureFile}; a row elsewhere would navigate the page`);
    return;
  }
  const box = await cdp.send("DOM.getBoxModel", { nodeId: target }, pageSession, 20_000).catch(() => null);
  if (box === null) {
    need("preview-back-chip", "the row has no box to click");
    return;
  }
  const q = box.model.content;
  await press({ x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2 }, 0);
  const shown = await waitFor("the Back chip", async () => ((await uiState())?.back ? true : null), 6_000).catch(
    () => null,
  );
  if (shown === null) {
    need("preview-back-chip", "the row click did not produce a Back chip");
    return;
  }
  await shoot("back-chip");
  happened("preview-back-chip", "Back chip captured after a trusted click on a same-file usages row");
  // Leave the page as found: use the chip (a trusted click on its real button) to scroll back.
  const back = await evalPage(`(() => {
    for (const c of document.body.children) {
      const b = c.shadowRoot && [...c.shadowRoot.querySelectorAll("button")].find((x) => x.textContent.trim() === "Back");
      if (b) { const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    }
    return null;
  })()`);
  if (back !== null) {
    await press(back, 0);
    await sleep(500);
  }
}
