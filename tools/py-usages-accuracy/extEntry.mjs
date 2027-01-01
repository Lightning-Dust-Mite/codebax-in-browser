// Node-side entry for the accuracy tool: the extension's REAL shard decoders, query functions and panel-state rule, bundled by
// measure.mjs. Nothing here is re-implemented; the tool only asks the same questions the panel asks.

export { usagesState } from "../../apps/extension/src/analyzer/refCoverage.ts";
export { decodeShard, lookup } from "../../apps/extension/src/defShard.ts";
export { decodeRefShard, usagesOf } from "../../apps/extension/src/refShard.ts";
