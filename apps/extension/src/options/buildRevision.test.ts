// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { BUILD_REVISION_ID, buildRevisionLine } from "./buildRevision";

describe("buildRevisionLine", () => {
  it("renders exactly `Build <revision>` as text", () => {
    const line = buildRevisionLine(document, "4ca19efb4dcc");
    expect(line.textContent).toBe("Build 4ca19efb4dcc");
    expect(line.id).toBe(BUILD_REVISION_ID);
  });

  it("never parses its input as markup", () => {
    const line = buildRevisionLine(document, "<img src=x onerror=alert(1)>");
    expect(line.children).toHaveLength(0);
    expect(line.textContent).toBe("Build <img src=x onerror=alert(1)>");
  });
});
