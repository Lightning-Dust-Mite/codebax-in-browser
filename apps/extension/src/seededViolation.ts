// SEEDED VIOLATION (CIB-40 acceptance): not to be merged
import { readFileSync } from "node:fs";
import { isReliable } from "../../../tools/bench/src/sampler";

export const seeded = [readFileSync, isReliable];
