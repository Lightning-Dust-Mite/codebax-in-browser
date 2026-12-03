// Decides the same-tree guard for the workflow (see guardDecision in lib.mjs) and prints the decision as JSON.
// env: EVENT_NAME, BASE_REF (may be empty), UNCHANGED ("1" when git diff against the base is clean). Exit 1 when the decision is not ok.
import { guardDecision } from "./lib.mjs";

const decision = guardDecision({
  event: process.env.EVENT_NAME ?? "",
  baseRef: process.env.BASE_REF ?? "",
  unchanged: process.env.UNCHANGED === "1",
});
console.log(JSON.stringify(decision));
process.exit(decision.ok ? 0 : 1);
