import { encodeCanonicalCbor } from "@dyffr/codec";
import type { Blake3Hasher, JsonObject, ProtocolVersion, ViewSig } from "@dyffr/contracts";
import {
  buildMerkleTrieCore,
  computeAttestationCore,
  extractRepairSubtreeCore,
  parseHaveAttestationCore,
  verifyHaveAttestationCore,
} from "./merkle.core";
import type { MerkleAttestation, MerkleRepairResult, MerkleTrie } from "./merkle.types";

export function parseHaveAttestation(raw: string): MerkleAttestation {
  return parseHaveAttestationCore(raw);
}

export function buildMerkleTrie(
  protocolVer: ProtocolVersion,
  entities: readonly JsonObject[],
  keyField: string,
  hasher?: Blake3Hasher,
): MerkleTrie {
  return buildMerkleTrieCore(protocolVer, entities, keyField, encodeCanonicalCbor, hasher);
}

export function computeAttestation(
  protocolVer: ProtocolVersion,
  sliceEntities: readonly JsonObject[],
  keyField: string,
  viewSig?: ViewSig | null,
  hasher?: Blake3Hasher,
): MerkleAttestation {
  return computeAttestationCore(protocolVer, sliceEntities, keyField, viewSig, encodeCanonicalCbor, hasher);
}

export function verifyHaveAttestation(expected: MerkleAttestation, actual: MerkleAttestation): boolean {
  return verifyHaveAttestationCore(expected, actual);
}

export function extractRepairSubtree(trie: MerkleTrie, prefix: string, hasher?: Blake3Hasher): MerkleRepairResult {
  return extractRepairSubtreeCore(trie, prefix, encodeCanonicalCbor, hasher);
}
