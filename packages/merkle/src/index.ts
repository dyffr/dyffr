import { type Blake3Hasher, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { ViewSig } from "@dyffr/viewsig";

export interface Radix16Node {
  readonly prefix: string;
  readonly hash: string;
  readonly count: number;
  readonly children: readonly (Radix16Node | null)[];
}

export interface MerkleTrie {
  readonly root: string;
  readonly count: number;
  readonly head: Radix16Node;
  readonly keyField: string;
}

export interface MerkleAttestation {
  readonly root: string;
  readonly count: number;
}

export interface MerkleRepairResult {
  readonly prefix: string;
  readonly entities: readonly JsonObject[];
  readonly attestation: MerkleAttestation;
}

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
