export type { MerkleAttestation, MerkleRepairResult, MerkleTrie, Radix16Node } from "./merkle.types";
export {
  buildMerkleTrie,
  computeAttestation,
  extractRepairSubtree,
  parseHaveAttestation,
  verifyHaveAttestation,
} from "./merkle.wire";
