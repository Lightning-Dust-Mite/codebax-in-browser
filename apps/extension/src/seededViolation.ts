// SEEDED VIOLATION (CIB-40 acceptance): not to be merged
import { readFileSync } from "node:fs";
import { sampleOnce } from "../../../tools/bench/src/sampler";

export const seeded = [readFileSync, sampleOnce];
