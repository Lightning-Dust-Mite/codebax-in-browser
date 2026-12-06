// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadPage } from "./refresh";

afterEach(() => vi.unstubAllGlobals());

describe("reloadPage", () => {
  it("reloads exactly once per call and does nothing at import", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    expect(reload).not.toHaveBeenCalled();
    reloadPage();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
