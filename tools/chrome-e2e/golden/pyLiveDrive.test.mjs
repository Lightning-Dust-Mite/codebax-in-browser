// The pure part of the live Python journey driver (CIB-45): usages rows are read as visible text from the closed-shadow outer HTML.
import assert from "node:assert/strict";
import test from "node:test";
import { textOfHtml } from "./pyLiveDrive.mjs";

test("outer HTML of a usages row becomes its visible text", () => {
  assert.equal(
    textOfHtml('<button class="row">  src/tomli/_parser.py <span>:626</span>\n</button>'),
    "src/tomli/_parser.py :626",
  );
});
