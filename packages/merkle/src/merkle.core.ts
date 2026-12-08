import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/codec";
import type { MerkleAttestation, MerkleRepairResult, MerkleTrie } from "./merkle.types";

export function parseHaveAttestation(_raw: string): MerkleAttestation {
  throw new UnimplementedError("parseHaveAttestation");
}

export function buildMerkleTrie(
  _protocolVer: ProtocolVersion,
  _entities: readonly JsonObject[],
  _keyField: string,
  _hasher?: Blake3Hasher,
): MerkleTrie {
  throw new UnimplementedError("buildMerkleTrie");
}

export function computeAttestation(
  _protocolVer: ProtocolVersion,
  _sliceEntities: readonly JsonObject[],
  _keyField: string,
  _viewSig?: ViewSig | null,
  _hasher?: Blake3Hasher,
): MerkleAttestation {
  throw new UnimplementedError("computeAttestation");
}

export function verifyHaveAttestation(_expected: MerkleAttestation, _actual: MerkleAttestation): boolean {
  throw new UnimplementedError("verifyHaveAttestation");
}

export function extractRepairSubtree(_trie: MerkleTrie, _prefix: string): MerkleRepairResult {
  throw new UnimplementedError("extractRepairSubtree");
}
